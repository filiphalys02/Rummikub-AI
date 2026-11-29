// Rummikub - silnik zasad (port rk_env.py) i stan partii "Ty vs sieć".
// Czysty JS bez zależności - działa w głównym wątku i w workerze.

export const N_COLORS = 4, N_NUM = 13, N_REAL = 52, JOKER = 52, N_TYPES = 53;
export const COPIES = 2, HAND = 14, INIT_MELD = 30, JOKER_PENALTY = 30, N_IDS = 106, MAX_PLIES = 400;

// id kafelka 0..105: typ = id % 52 dla 0..103 (dwa komplety), 104 i 105 to jokery
export const typeOfId = id => (id >= 104 ? JOKER : id % 52);
export const colorOf = t => (t === JOKER ? -1 : Math.floor(t / N_NUM));
export const numOf = t => (t === JOKER ? 0 : (t % N_NUM) + 1);
export const tid = (color, num) => color * N_NUM + (num - 1);
export const penaltyOf = t => (t === JOKER ? JOKER_PENALTY : numOf(t));

export function countsOf(types) {
  const c = new Int8Array(N_TYPES);
  for (const t of types) c[t]++;
  return c;
}

/**
 * Interpretacja poprawnego układu (lista typów, kolejność dowolna) o maksymalnej wartości.
 * Zwraca {kind:'run'|'group', value, start?, number?} albo null.
 */
export function interpretMeld(types) {
  const n = types.length;
  if (n < 3) return null;
  const reals = types.filter(t => t !== JOKER);
  if (!reals.length) return null;
  const nums = reals.map(numOf), cols = reals.map(colorOf);
  const distinct = a => new Set(a).size === a.length;
  let best = null;
  if (n <= 4 && new Set(nums).size === 1 && distinct(cols)) best = {kind: 'group', value: nums[0] * n, number: nums[0]};
  if (new Set(cols).size === 1 && distinct(nums) && n <= N_NUM) {
    const lo = Math.min(...nums), hi = Math.max(...nums);
    if (hi - lo + 1 <= n) {
      const sHi = Math.min(lo, N_NUM + 1 - n), sLo = Math.max(1, hi - n + 1);
      if (sLo <= sHi) {
        const v = n * sHi + (n * (n - 1)) / 2;
        if (!best || v > best.value) best = {kind: 'run', value: v, start: sHi, color: cols[0]};
      }
    }
  }
  return best;
}

export const checkMeld = types => { const r = interpretMeld(types); return r ? r.value : null; };

/** Ułożenie układu do wyświetlenia: [{id, type, as}] gdzie `as` = {color,num} jaki kafelek zastępuje joker (lub null). */
export function arrangeMeld(ids) {
  const items = ids.map(id => ({id, type: typeOfId(id), as: null}));
  const info = interpretMeld(items.map(i => i.type));
  const byNum = (a, b) => (colorOf(a.type) - colorOf(b.type)) || (numOf(a.type) - numOf(b.type));
  if (!info) {
    items.sort((a, b) => (a.type === JOKER) - (b.type === JOKER) || byNum(a, b));
    return {valid: false, value: 0, items};
  }
  const jokers = items.filter(i => i.type === JOKER);
  const reals = items.filter(i => i.type !== JOKER);
  if (info.kind === 'run') {
    const out = [];
    for (let k = 0; k < items.length; k++) {
      const num = info.start + k;
      const i = reals.findIndex(r => numOf(r.type) === num);
      if (i >= 0) out.push(reals.splice(i, 1)[0]);
      else { const j = jokers.pop(); j.as = {color: info.color, num}; out.push(j); }
    }
    return {valid: true, value: info.value, kind: 'run', items: out};
  }
  reals.sort(byNum);
  const used = new Set(reals.map(r => colorOf(r.type)));
  const free = [0, 1, 2, 3].filter(c => !used.has(c));
  for (const j of jokers) j.as = {color: free.shift() ?? -1, num: info.number};
  return {valid: true, value: info.value, kind: 'group', items: [...reals, ...jokers]};
}

export const meldValue = ids => checkMeld(ids.map(typeOfId));

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export class Game {
  constructor() {
    const ids = shuffle(Array.from({length: N_IDS}, (_, i) => i));
    this.hands = [ids.slice(0, HAND), ids.slice(HAND, 2 * HAND)];   // 0 = człowiek, 1 = sieć
    this.pool = ids.slice(2 * HAND);
    this.table = [];                                                  // lista układów (lista id)
    this.melded = [false, false];
    this.toMove = 0;
    this.passes = 0;
    this.plies = 0;
    this.over = false;
    this.winner = null;                                               // 0 / 1 / -1 (remis)
    this.lastPlayed = new Set();                                      // id wyłożone ostatnim ruchem sieci
  }

  tableIds() { return this.table.flat(); }
  penalty(p) { return this.hands[p].reduce((s, id) => s + penaltyOf(typeOfId(id)), 0); }

  /** Sprawdza propozycję ruchu gracza p. Zwraca {ok:true, played:[id]} albo {ok:false, error}. */
  validate(p, newTable, newRack) {
    const before = [...this.tableIds(), ...this.hands[p]].sort((a, b) => a - b);
    const after = [...newTable.flat(), ...newRack].sort((a, b) => a - b);
    if (before.length !== after.length || before.some((v, i) => v !== after[i])) return {ok: false, error: 'tilesChanged'};
    const onTable = new Set(newTable.flat());
    if (this.tableIds().some(id => !onTable.has(id))) return {ok: false, error: 'tableTileTaken'};
    const rackSet = new Set(newRack);
    const played = this.hands[p].filter(id => !rackSet.has(id));
    if (!played.length) return {ok: false, error: 'nothingPlayed'};
    if (newTable.some(m => meldValue(m) === null)) return {ok: false, error: 'invalidMeld'};
    if (!this.melded[p]) {
      const key = m => [...m].sort((a, b) => a - b).join(',');
      const cur = new Map();
      for (const m of newTable) cur.set(key(m), (cur.get(key(m)) || 0) + 1);
      for (const m of this.table) {
        const k = key(m);
        if (!cur.get(k)) return {ok: false, error: 'oldMeldsChanged'};
        cur.set(k, cur.get(k) - 1);
      }
      let sum = 0;
      for (const m of newTable) {
        const k = key(m);
        if (cur.get(k) > 0) { cur.set(k, cur.get(k) - 1); sum += meldValue(m); }
      }
      if (sum < INIT_MELD) return {ok: false, error: 'initial30', sum};
    }
    return {ok: true, played};
  }

  commitPlay(p, newTable, newRack, played) {
    this.table = newTable.map(m => [...m]);
    this.hands[p] = [...newRack];
    this.melded[p] = true;
    this.passes = 0;
    if (p === 1) this.lastPlayed = new Set(played);
    this.#after(p);
  }

  /** Dobranie kafelka (lub pas przy pustym stosie). Zwraca dobrane id albo null. */
  draw(p) {
    let id = null;
    if (this.pool.length) { id = this.pool.pop(); this.hands[p].push(id); this.passes = 0; }
    else this.passes++;
    if (p === 1) this.lastPlayed = new Set();
    this.#after(p);
    return id;
  }

  #after(p) {
    this.plies++;
    if (this.hands[p].length === 0) { this.over = true; this.winner = p; return; }
    if (this.passes >= 2 || this.plies >= MAX_PLIES) {
      const a = this.penalty(0), b = this.penalty(1);
      this.over = true;
      this.winner = a < b ? 0 : b < a ? 1 : -1;
      return;
    }
    this.toMove = 1 - p;
  }
}
