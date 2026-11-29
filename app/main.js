// Rummikub: Ty vs sieć. Interfejs gry; zasady w engine.js, AI w ai-worker.js (sieć ONNX + solver ILP).

import {Game, INIT_MELD, JOKER, N_TYPES, arrangeMeld, colorOf, countsOf, numOf, typeOfId} from './engine.js';

const I18N = {
  en: {
    subtitle: 'BOARD GAME', rules: 'RULES', pool: 'Pool', aiTiles: 'AI tiles', yourTiles: 'Your tiles',
    table: 'Table', rack: 'Your rack', endTurn: 'END TURN', draw: 'DRAW A TILE', undo: 'UNDO',
    sortNum: 'SORT 123', sortColor: 'SORT BY COLOUR', newMeld: '+ new meld', gameOver: 'GAME OVER', you: 'YOU', ai: 'AI',
    penalty: 'POINTS LEFT ON THE RACK', again: 'PLAY AGAIN', loading: 'Loading the network…',
    yourTurn: 'Your turn: arrange tiles and press END TURN, or draw a tile.',
    aiThinking: 'AI is thinking', aiDrew: 'AI drew a tile.', aiPassed: 'AI passed (the pool is empty).',
    meldInfo: s => `first meld: ${s} / ${INIT_MELD} points`,
    win: 'YOU WIN!', lose: 'AI WINS', drawGame: 'DRAW', blocked: 'Blocked game - fewer points left wins.',
    cantTakeBack: 'Tiles that were on the table at the start of your turn cannot go back to the rack.',
    e_invalidMeld: 'Every group on the table must be a valid run (3+ consecutive, one colour) or group (3-4 same number, different colours).',
    e_nothingPlayed: 'Play at least one tile from your rack (or draw a tile).',
    e_oldMeldsChanged: 'Before your first meld you cannot touch the tiles already on the table.',
    e_initial30: s => `Your first meld must total at least ${INIT_MELD} points using only your own tiles (now: ${s}).`,
    e_tableTileTaken: 'All tiles that were on the table must stay on the table.', e_tilesChanged: 'Tile mismatch - press UNDO.',
    err: 'Error: ', rulesUrl: 'https://en.wikipedia.org/wiki/Rummikub',
  },
  pl: {
    subtitle: 'GRA PLANSZOWA', rules: 'ZASADY', pool: 'Stos', aiTiles: 'Kafelki AI', yourTiles: 'Twoje kafelki',
    table: 'Stół', rack: 'Twój stojak', endTurn: 'KONIEC TURY', draw: 'DOBIERZ KAFELEK', undo: 'COFNIJ',
    sortNum: 'SORTUJ 123', sortColor: 'SORTUJ WG KOLORU', newMeld: '+ nowy układ', gameOver: 'KONIEC GRY', you: 'TY', ai: 'AI',
    penalty: 'PUNKTY NA STOJAKU', again: 'GRAJ PONOWNIE', loading: 'Ładowanie sieci…',
    yourTurn: 'Twoja tura: ułóż kafelki i kliknij KONIEC TURY albo dobierz kafelek.',
    aiThinking: 'AI myśli', aiDrew: 'AI dobrało kafelek.', aiPassed: 'AI pasuje (stos jest pusty).',
    meldInfo: s => `pierwsze wyłożenie: ${s} / ${INIT_MELD} pkt`,
    win: 'WYGRYWASZ!', lose: 'WYGRYWA AI', drawGame: 'REMIS', blocked: 'Blokada - wygrywa mniej punktów na stojaku.',
    cantTakeBack: 'Kafelki, które leżały na stole na początku Twojej tury, nie mogą wrócić na stojak.',
    e_invalidMeld: 'Każdy układ na stole musi być poprawną sekwencją (3+ kolejne, jeden kolor) lub grupą (3-4 ta sama liczba, różne kolory).',
    e_nothingPlayed: 'Wyłóż co najmniej jeden kafelek ze stojaka (albo dobierz kafelek).',
    e_oldMeldsChanged: 'Przed pierwszym wyłożeniem nie wolno ruszać kafelków leżących już na stole.',
    e_initial30: s => `Pierwsze wyłożenie musi mieć co najmniej ${INIT_MELD} pkt z Twoich własnych kafelków (teraz: ${s}).`,
    e_tableTileTaken: 'Wszystkie kafelki ze stołu muszą na nim zostać.', e_tilesChanged: 'Niezgodność kafelków - kliknij COFNIJ.',
    err: 'Błąd: ', rulesUrl: 'https://pl.wikipedia.org/wiki/Rummikub',
  },
};

const $ = s => document.querySelector(s);
let lang = localStorage.getItem('rk-lang') || 'en';
let sortMode = 'num';
let game, work, origRack, origTableSet, sel = null, busy = true, workerReady = false;
let msgState = {key: 'loading', cls: ''};
let dragId = null, lastDrawnId = null;   // kafelek, który gracz ostatnio dobrał - podświetlany na stojaku

const tr = (k, ...a) => { const v = I18N[lang][k]; return typeof v === 'function' ? v(...a) : v; };
const myTurn = () => game && !game.over && game.toMove === 0 && !busy;

// ---------- worker ----------
const worker = new Worker(new URL('./ai-worker.js', import.meta.url), {type: 'module'});
let nextReq = 1;
const waiters = new Map();
worker.onmessage = ev => {
  const m = ev.data;
  if (m.type === 'ready') { workerReady = true; startGame(); }
  else if (m.type === 'error') {
    if (m.id && waiters.has(m.id)) { waiters.get(m.id).reject(new Error(m.message)); waiters.delete(m.id); }
    else setMsg('err', 'bad', m.message);
  } else if (m.type === 'move' && waiters.has(m.id)) { waiters.get(m.id).resolve(m.move); waiters.delete(m.id); }
};
const askWorker = state => new Promise((resolve, reject) => {
  const id = nextReq++;
  waiters.set(id, {resolve, reject});
  worker.postMessage({type: 'choose', id, state});
});

// ---------- tekst / komunikaty ----------
function setMsg(key, cls = '', ...args) {
  msgState = {key, cls, args};
  const el = $('#msg');
  el.className = 'msg ' + cls;
  const text = !key ? '' : key === 'err' ? tr('err') + args[0] : tr(key, ...args);
  el.innerHTML = key === 'aiThinking' ? `${text}<span class="dots"><span>.</span><span>.</span><span>.</span></span>` : text;
}
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove('show'), 4200);
}
function applyLang() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i]').forEach(e => { e.textContent = tr(e.dataset.i); });
  $('#btnSort').textContent = tr(sortMode === 'num' ? 'sortColor' : 'sortNum');
  document.querySelectorAll('.lang button').forEach(b => b.classList.toggle('on', b.dataset.lang === lang));
  $('#rules').href = tr('rulesUrl');
  setMsg(msgState.key, msgState.cls, ...(msgState.args || []));
  if (game) render();
}

// ---------- kafelki ----------
function tileEl(id, as = null, cls = '') {
  const t = typeOfId(id);
  const d = document.createElement('div');
  d.className = `tile ${t === JOKER ? 'joker' : 'c' + colorOf(t)} ${cls}`;
  d.dataset.id = id;
  d.textContent = t === JOKER ? '☺' : numOf(t);
  if (t === JOKER && as && as.num) {
    const s = document.createElement('span');
    s.className = 'as';
    s.textContent = as.num;
    d.appendChild(s);
  }
  if (id === sel) d.classList.add('sel');
  if (game.lastPlayed.has(id)) d.classList.add('aimove');
  if (id === lastDrawnId) d.classList.add('placed');
  d.draggable = true;
  d.addEventListener('dragstart', e => { dragId = id; e.dataTransfer.setData('text/plain', String(id)); e.dataTransfer.effectAllowed = 'move'; d.classList.add('dragging'); });
  d.addEventListener('dragend', () => { d.classList.remove('dragging'); dragId = null; });
  d.addEventListener('click', e => { e.stopPropagation(); onTileClick(id); });
  return d;
}

function where(id) {
  if (work.rack.includes(id)) return {kind: 'rack'};
  const index = work.table.findIndex(m => m.includes(id));
  return index >= 0 ? {kind: 'meld', meld: work.table[index]} : null;
}

function moveTile(id, dest) {
  if (!myTurn()) return;
  const src = where(id);
  if (!src) return;
  if (dest.kind === 'rack' && !origRack.has(id)) { toast(tr('cantTakeBack')); return; }
  if (dest.kind === 'meld' && src.kind === 'meld' && src.meld === dest.meld) { sel = null; render(); return; }
  if (src.kind === 'rack') work.rack.splice(work.rack.indexOf(id), 1);
  else src.meld.splice(src.meld.indexOf(id), 1);
  if (dest.kind === 'rack') work.rack.push(id);
  else if (dest.kind === 'new') work.table.push([id]);
  else dest.meld.push(id);
  work.table = work.table.filter(m => m.length);
  sel = null;
  render();
}

function onTileClick(id) {
  if (!myTurn()) return;
  if (sel === null) { sel = id; render(); return; }
  if (sel === id) { sel = null; render(); return; }
  const at = where(id);
  if (at && at.kind === 'meld') moveTile(sel, {kind: 'meld', meld: at.meld});
  else { sel = id; render(); }
}

function dropZone(el, dest) {
  el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('drop'); });
  el.addEventListener('dragleave', () => el.classList.remove('drop'));
  el.addEventListener('drop', e => {
    e.preventDefault();
    el.classList.remove('drop');
    const id = Number(e.dataTransfer.getData('text/plain'));
    if (!Number.isNaN(id)) moveTile(id, typeof dest === 'function' ? dest() : dest);
  });
  el.addEventListener('click', () => { if (sel !== null) moveTile(sel, typeof dest === 'function' ? dest() : dest); });
}

// ---------- rysowanie ----------
const rackKey = id => {
  const t = typeOfId(id);
  if (t === JOKER) return 1e6;
  return sortMode === 'num' ? numOf(t) * 10 + colorOf(t) : colorOf(t) * 100 + numOf(t);
};

function render() {
  if (!game) return;
  const tbl = $('#table');
  tbl.replaceChildren();
  let newSum = 0;
  const origKeys = game.table.map(m => [...m].sort((a, b) => a - b).join(','));
  const unused = [...origKeys];
  work.table.forEach(m => {
    const arr = arrangeMeld(m);
    const el = document.createElement('div');
    el.className = 'meld' + (arr.valid ? '' : ' invalid') + (sel !== null ? ' target' : '');
    arr.items.forEach(it => el.appendChild(tileEl(it.id, it.as, origTableSet.has(it.id) || game.lastPlayed.has(it.id) ? '' : 'placed')));
    const v = document.createElement('span');
    v.className = 'val';
    v.textContent = arr.valid ? arr.value : '✗';
    el.appendChild(v);
    dropZone(el, {kind: 'meld', meld: m});
    tbl.appendChild(el);
    const key = [...m].sort((a, b) => a - b).join(',');
    const k = unused.indexOf(key);
    if (k >= 0) unused.splice(k, 1);
    else if (arr.valid) newSum += arr.value;
  });
  const nm = document.createElement('div');
  nm.className = 'newmeld' + (sel !== null ? ' target' : '');
  nm.textContent = tr('newMeld');
  dropZone(nm, {kind: 'new'});
  tbl.appendChild(nm);

  const rack = $('#rack');
  rack.replaceChildren();
  [...work.rack].sort((a, b) => rackKey(a) - rackKey(b)).forEach(id => rack.appendChild(tileEl(id)));
  if (!rack.dataset.bound) { dropZone(rack, {kind: 'rack'}); rack.dataset.bound = '1'; }

  $('#nPool').textContent = game.pool.length;
  $('#nAi').textContent = game.hands[1].length;
  $('#nMe').textContent = work.rack.length;
  $('#tableInfo').textContent = !game.melded[0] ? tr('meldInfo', newSum) : '';
  $('#rackInfo').textContent = '';
  const can = myTurn();
  $('#btnEnd').disabled = !can;
  $('#btnDraw').disabled = !can;
  $('#btnUndo').disabled = !can;
}

// ---------- przebieg gry ----------
function startGame() {
  game = new Game();
  $('#over').hidden = true;
  beginHumanTurn();
}

function beginHumanTurn() {
  work = {table: game.table.map(m => [...m]), rack: [...game.hands[0]]};
  origRack = new Set(game.hands[0]);
  origTableSet = new Set(game.tableIds());
  sel = null;
  busy = false;
  setMsg('yourTurn');
  render();
}

function afterMove() {
  if (game.over) { showOver(); return; }
  if (game.toMove === 1) aiTurn(); else beginHumanTurn();
}

function endTurn() {
  if (!myTurn()) return;
  const r = game.validate(0, work.table, work.rack);
  if (!r.ok) { toast(tr('e_' + r.error, r.sum ?? 0)); return; }
  busy = true;
  game.commitPlay(0, work.table, work.rack, r.played);
  game.lastPlayed = new Set();
  lastDrawnId = null;
  work = {table: game.table.map(m => [...m]), rack: [...game.hands[0]]};
  origTableSet = new Set(game.tableIds());
  render();
  afterMove();
}

function drawTile() {
  if (!myTurn()) return;
  busy = true;
  const id = game.draw(0);
  game.lastPlayed = new Set();
  lastDrawnId = id;   // podświetlenie dobranego kafelka na stojaku gracza
  work = {table: game.table.map(m => [...m]), rack: [...game.hands[0]]};
  origTableSet = new Set(game.tableIds());
  render();
  afterMove();
}

function mergeRuns(melds) {
  const info = melds.map(m => ({m, a: arrangeMeld(m)}));
  const pure = info.filter(x => x.a.valid && x.a.kind === 'run' && x.a.items.every(i => typeOfId(i.id) !== JOKER));
  const other = info.filter(x => !pure.includes(x));
  const byColor = new Map();
  for (const x of pure) {
    const c = colorOf(typeOfId(x.a.items[0].id));
    if (!byColor.has(c)) byColor.set(c, []);
    byColor.get(c).push(x.a.items.map(i => i.id));
  }
  const out = other.map(x => x.m);
  for (const runs of byColor.values()) {
    runs.sort((p, q) => numOf(typeOfId(p[0])) - numOf(typeOfId(q[0])));
    const merged = [];
    for (const r of runs) {
      const last = merged[merged.length - 1];
      if (last && numOf(typeOfId(last[last.length - 1])) + 1 === numOf(typeOfId(r[0]))) last.push(...r);
      else merged.push([...r]);
    }
    out.push(...merged);
  }
  return out;
}

function planAiPlay(cand) {
  const hand = game.hands[1];
  const groups = Array.from({length: N_TYPES}, () => []);
  if (game.melded[1]) game.tableIds().forEach(id => groups[typeOfId(id)].push(id));   // istniejące kafelki w pierwszej kolejności
  hand.forEach(id => groups[typeOfId(id)].push(id));
  const melds = cand.melds.map(types => types.map(t => groups[t].shift()));
  const used = new Set(melds.flat());
  const played = hand.filter(id => used.has(id));
  const newRack = hand.filter(id => !used.has(id));
  const newTable = mergeRuns(game.melded[1] ? melds : [...game.table.map(m => [...m]), ...melds]);
  return {newTable, newRack, played};
}

async function aiTurn() {
  busy = true;
  render();
  setMsg('aiThinking');
  const state = {
    table: Array.from(countsOf(game.tableIds().map(typeOfId))),
    rack: Array.from(countsOf(game.hands[1].map(typeOfId))),
    melded: game.melded[1], oppMelded: game.melded[0], oppN: game.hands[0].length, poolN: game.pool.length,
  };
  let move;
  try { move = await askWorker(state); }
  catch (e) { setMsg('err', 'bad', e.message); console.error(e); return; }
  let played = false;
  if (move.type === 'play') {
    const plan = planAiPlay(move.cand);
    const v = game.validate(1, plan.newTable, plan.newRack);
    if (v.ok) {
      game.commitPlay(1, plan.newTable, plan.newRack, v.played);
      played = true;
    } else console.error('AI proposed an invalid move:', v, move);
  }
  if (!played) {
    // nie pokazujemy, co AI dobrało z puli - to pozostaje ukryte, tak jak w grze fizycznej; samo zdarzenie zgłaszamy małym okienkiem,
    // bo w przeciwieństwie do zagrania kafelków (widać je na stole) inaczej nie byłoby wiadomo, że AI w ogóle wykonało ruch
    const drawn = game.draw(1);
    toast(tr(drawn === null ? 'aiPassed' : 'aiDrew'));
  }
  if (game.over) { showOver(); return; }
  beginHumanTurn();
}

function showOver() {
  busy = true;
  work = {table: game.table.map(m => [...m]), rack: [...game.hands[0]]};
  origRack = new Set(); origTableSet = new Set(game.tableIds());
  render();
  const p0 = game.penalty(0), p1 = game.penalty(1);
  $('#penMe').textContent = p0;
  $('#penAi').textContent = p1;
  const v = $('#verdict');
  v.className = 'verdict ' + (game.winner === 0 ? 'win' : game.winner === 1 ? 'lose' : 'draw');
  v.textContent = tr(game.winner === 0 ? 'win' : game.winner === 1 ? 'lose' : 'drawGame');
  const box = $('#airack');
  box.replaceChildren(...game.hands[1].map(id => tileEl(id)));
  $('#over').hidden = false;
  document.title = 'Rummikub AI';
}

// ---------- start ----------
document.querySelectorAll('.lang button').forEach(b => b.addEventListener('click', () => {
  lang = b.dataset.lang;
  localStorage.setItem('rk-lang', lang);
  applyLang();
}));
$('#btnEnd').addEventListener('click', endTurn);
$('#btnDraw').addEventListener('click', drawTile);
$('#btnUndo').addEventListener('click', () => { if (myTurn()) beginHumanTurn(); });
$('#btnSort').addEventListener('click', () => { sortMode = sortMode === 'num' ? 'color' : 'num'; applyLang(); });
$('#again').addEventListener('click', startGame);

// do testów w konsoli / Playwright
window.__rk = {get game() { return game; }, get work() { return work; }, moveTile, endTurn, drawTile, render};
applyLang();
