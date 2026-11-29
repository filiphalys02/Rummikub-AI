// Worker: sieć (ONNX Runtime Web, WASM) + solver ILP (HiGHS-WASM). Liczy ruchy AI poza głównym wątkiem.
// Protokół:  {type:'choose', id, state}  ->  {type:'move', id, move}
//            na starcie: {type:'ready'} albo {type:'error', message}

import * as ort from './vendor/ort.wasm.min.mjs';
import {chooseMove} from './ai.js';
import {Solver, loadHighs} from './solver.js';
import {N_TYPES} from './engine.js';

ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

let session = null, solver = null;

async function evalFn(racks, tables, scals) {
  const n = racks.length;
  const rk = new Float32Array(n * N_TYPES), tb = new Float32Array(n * N_TYPES), sc = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    rk.set(racks[i], i * N_TYPES);
    tb.set(tables[i], i * N_TYPES);
    sc.set(scals[i], i * 4);
  }
  const out = await session.run({
    rack: new ort.Tensor('float32', rk, [n, N_TYPES]),
    table: new ort.Tensor('float32', tb, [n, N_TYPES]),
    scal: new ort.Tensor('float32', sc, [n, 4]),
  });
  return out.value.data;
}

const ready = (async () => {
  const [s, highs] = await Promise.all([
    ort.InferenceSession.create(new URL('./model.onnx', import.meta.url).href, {executionProviders: ['wasm'], graphOptimizationLevel: 'all'}),
    loadHighs(import.meta.url),
  ]);
  session = s;
  solver = new Solver(highs);
  postMessage({type: 'ready'});
})().catch(e => { postMessage({type: 'error', message: String(e && e.message || e)}); throw e; });

self.onmessage = async ev => {
  const m = ev.data;
  if (m.type !== 'choose') return;
  try {
    await ready;
    const st = m.state;
    const move = await chooseMove(solver, evalFn, {
      table: Int8Array.from(st.table), rack: Int8Array.from(st.rack), melded: st.melded, oppMelded: st.oppMelded,
      oppN: st.oppN, poolN: st.poolN,
    });
    if (move.cand) move.cand = {melds: move.cand.melds, rack: Array.from(move.cand.rack), table: Array.from(move.cand.table)};
    postMessage({type: 'move', id: m.id, move});
  } catch (e) {
    postMessage({type: 'error', id: m.id, message: String(e && e.message || e)});
  }
};
