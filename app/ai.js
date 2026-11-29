// Wybór ruchu AI: kandydaci z ILP (solver.js) oceniani siecią wartości; "dobierz" = wartość oczekiwana po losowaniu.
// evalFn(racks, tables, scals) -> Promise<Float32Array>   (n wierszy, jak w rk_play.NetPolicy)

import {COPIES, N_TYPES} from './engine.js';

/**
 * state: {table, rack (Int8Array(53)), melded, oppMelded, oppN, poolN}
 * Zwraca {type:'draw'|'play', cand?, value, drawValue, values}.
 */
export async function chooseMove(solver, evalFn, state) {
  const {table, rack, melded, oppMelded, oppN, poolN} = state;
  const cands = solver.candidates(table, rack, melded);
  const win = cands.find(c => c.rack.every(v => v === 0));
  if (win) return {type: 'play', cand: win, value: 1, drawValue: null, values: []};
  if (!cands.length) return {type: 'draw', value: null, drawValue: null, values: []};

  const racks = [], tables = [], scals = [];
  for (const c of cands) { racks.push(c.rack); tables.push(c.table); scals.push([oppN, poolN, 1, oppMelded ? 1 : 0]); }

  // opcja "dobierz": średnia wartość po losowaniu nieznanego kafelka (ważona liczbą egzemplarzy)
  const drawRows = [];
  if (poolN > 0) {
    for (let t = 0; t < N_TYPES; t++) {
      const unseen = Math.max(0, COPIES - rack[t] - table[t]);
      if (!unseen) continue;
      const r = Int8Array.from(rack);
      r[t]++;
      drawRows.push({w: unseen, rack: r});
    }
    for (const d of drawRows) { racks.push(d.rack); tables.push(table); scals.push([oppN, poolN - 1, melded ? 1 : 0, oppMelded ? 1 : 0]); }
  } else {
    drawRows.push({w: 1, rack});
    racks.push(rack); tables.push(table); scals.push([oppN, 0, melded ? 1 : 0, oppMelded ? 1 : 0]);
  }
  const v = await evalFn(racks, tables, scals);
  const values = Array.from(v.slice(0, cands.length));
  let sw = 0, sv = 0;
  drawRows.forEach((d, i) => { sw += d.w; sv += d.w * v[cands.length + i]; });
  const drawValue = sv / sw;
  let best = 0;
  values.forEach((x, i) => { if (x > values[best]) best = i; });
  if (values[best] >= drawValue) return {type: 'play', cand: cands[best], value: values[best], drawValue, values};
  return {type: 'draw', value: null, drawValue, values};
}
