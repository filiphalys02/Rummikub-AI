// Generator ruchów AI: ILP (HiGHS-WASM) - port rk_solver.py. Ten sam katalog układów i te same profile celu.

import {COPIES, INIT_MELD, JOKER, N_COLORS, N_NUM, N_REAL, N_TYPES, numOf, tid} from './engine.js';

// ---------- katalog układów (kolejność jak w rk_env.py) ----------
export const MELDS = [];   // {real: [[typ, ile]...], jok, value, size}
{
  const popcount = x => { let c = 0; for (; x; x >>= 1) c += x & 1; return c; };
  for (let c = 0; c < N_COLORS; c++) {
    for (let len = 3; len <= 5; len++) {
      for (let s = 1; s <= N_NUM - len + 1; s++) {
        for (let mask = 0; mask < (1 << len); mask++) {
          const j = popcount(mask);
          if (j > 2) continue;
          const real = [];
          for (let i = 0; i < len; i++) if (!((mask >> i) & 1)) real.push([tid(c, s + i), 1]);
          MELDS.push({real, jok: j, value: len * s + (len * (len - 1)) / 2, size: len});
        }
      }
    }
  }
  for (let n = 1; n <= N_NUM; n++) {
    for (let cmask = 1; cmask < 16; cmask++) {
      const k = popcount(cmask);
      for (let j = 0; j < 3; j++) {
        if (k + j < 3 || k + j > 4) continue;
        const real = [];
        for (let c = 0; c < N_COLORS; c++) if ((cmask >> c) & 1) real.push([tid(c, n), 1]);
        MELDS.push({real, jok: j, value: n * (k + j), size: k + j});
      }
    }
  }
}
export const N_MELDS = MELDS.length;   // 1649

// ---------- profile wag celu (jak PROFILES w rk_solver.py) ----------
export const PROFILES = [
  [1, 0, 1], [0, 1, 30], [1, 0, -0.5], [0, 1, -5], [1, 0.1, 1], [1, -0.05, 1], [-1, 0, -3], [-1, 0.05, -3],
];

export function profileWeights(i) {
  const [a, b, wj] = PROFILES[i];
  const w = new Float64Array(N_TYPES);
  for (let t = 0; t < N_REAL; t++) w[t] = a + b * numOf(t);
  w[JOKER] = wj;
  return w;
}

export async function loadHighs(baseUrl) {
  const src = await (await fetch(new URL('vendor/highs.js', baseUrl))).text();
  const Module = new Function(`${src}\n;return Module;`)();
  return Module({locateFile: f => new URL(`vendor/${f}`, baseUrl).href});
}

export class Solver {
  constructor(highs) { this.highs = highs; }

  /**
   * Kandydaci ruchów wykładających: [{rack: Int8Array(53), table: Int8Array(53), melds: [[typy]]}].
   * table/rack - liczności typów; melded - czy gracz już wyłożył. `melds`: po meld - nowy układ CAŁEGO stołu,
   * przed meld - tylko nowe układy (stół zostaje bez zmian).
   */
  candidates(table, rack, melded, profiles = [0, 1, 2, 3, 4, 5, 6, 7]) {
    let total = 0, pts = 0;
    for (let t = 0; t < N_TYPES; t++) total += rack[t];
    for (let t = 0; t < N_REAL; t++) pts += rack[t] * numOf(t);
    if (total < 1 || (!melded && pts + 13 * rack[JOKER] < INIT_MELD)) return [];

    const T = new Int32Array(N_TYPES);
    if (melded) for (let t = 0; t < N_TYPES; t++) T[t] = table[t];
    const avail = new Int32Array(N_TYPES);
    let nT = 0;
    for (let t = 0; t < N_TYPES; t++) { avail[t] = T[t] + rack[t]; nT += T[t]; }

    const cols = [];
    MELDS.forEach((m, k) => {
      if (m.jok <= avail[JOKER] && m.real.every(([t, c]) => c <= avail[t])) cols.push(k);
    });
    if (!cols.length) return [];

    const rows = Array.from({length: N_TYPES}, () => []);
    cols.forEach((k, ci) => {
      const m = MELDS[k];
      for (const [t, c] of m.real) rows[t].push(`${c} m${ci}`);
      if (m.jok) rows[JOKER].push(`${m.jok} m${ci}`);
    });
    const cons = [];
    for (let t = 0; t < N_TYPES; t++) {
      if (!rows[t].length) continue;
      const e = rows[t].join(' + ');
      if (T[t] > 0) cons.push(`lo${t}: ${e} >= ${T[t]}`);
      cons.push(`hi${t}: ${e} <= ${avail[t]}`);
    }
    for (let t = 0; t < N_TYPES; t++) if (T[t] > 0 && !rows[t].length) return [];   // kafelka stołu nie da się ułożyć
    cons.push(`cnt: ${cols.map((k, ci) => `${MELDS[k].size} m${ci}`).join(' + ')} >= ${nT + 1}`);
    if (!melded) cons.push(`val: ${cols.map((k, ci) => `${MELDS[k].value} m${ci}`).join(' + ')} >= ${INIT_MELD}`);
    const bounds = cols.map((_, ci) => `0 <= m${ci} <= 2`);
    const gens = cols.map((_, ci) => `m${ci}`).join(' ');

    const seen = new Set(), out = [];
    for (let pi = 0; pi < profiles.length; pi++) {
      const w = profileWeights(profiles[pi]);
      const obj = cols.map((k, ci) => {
        const m = MELDS[k];
        let c = m.jok * w[JOKER];
        for (const [t, n] of m.real) c += n * w[t];
        return `${c.toFixed(4)} m${ci}`;
      }).join(' + ').replace(/\+ -/g, '- ');
      const lp = `Maximize\n obj: ${obj}\nSubject To\n ${cons.join('\n ')}\nBounds\n ${bounds.join('\n ')}\nGenerals\n ${gens}\nEnd\n`;
      let sol;
      try { sol = this.highs.solve(lp, {mip_rel_gap: 0, time_limit: 3}); }   // uwaga: output_flag:false psuje parser highs-js 1.8.0
      catch (e) { sol = null; this.lastError = String(e && e.message || e); }
      if (!sol || !['Optimal', 'Time limit reached'].includes(sol.Status) || !sol.Columns) {
        this.lastError = this.lastError || (sol && sol.Status);
        if (pi === 0) return [];
        continue;
      }
      const melds = [], x = new Int32Array(N_TYPES);
      cols.forEach((k, ci) => {
        const col = sol.Columns[`m${ci}`];
        const y = col ? Math.round(col.Primal) : 0;
        const m = MELDS[k];
        for (let r = 0; r < y; r++) {
          const types = [];
          for (const [t, n] of m.real) for (let q = 0; q < n; q++) types.push(t);
          for (let q = 0; q < m.jok; q++) types.push(JOKER);
          melds.push(types);
          for (const t of types) x[t]++;
        }
      });
      const newRack = new Int8Array(N_TYPES), newTable = new Int8Array(N_TYPES);
      for (let t = 0; t < N_TYPES; t++) {
        const played = x[t] - T[t];
        newRack[t] = rack[t] - played;
        newTable[t] = table[t] + played;
      }
      const key = newRack.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({rack: newRack, table: newTable, melds});
    }
    return out;
  }
}
