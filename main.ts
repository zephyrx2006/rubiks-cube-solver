// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, written from scratch.
// Single file, Node 22, no dependencies, no network, no clock, no randomness.
// Determinism: every search is bounded by fixed node counts, never by wall time,
// so two executions write byte-identical outputs.
//
// How it works:
// - Cubie model (corner/edge permutation + orientation), coordinates twist (3^7),
//   flip (2^11), slice (C(12,4)), corner perm (8!), UD-edge perm (8!), slice-edge
//   perm (4!). All move/prune tables are generated at startup from the six face turns.
// - Phase 1 (iterative deepening on depth d1): reach the subgroup G1 (all oriented,
//   slice edges in the slice), guided by the combined slice/flip and slice/twist
//   prune tables.
// - Phase 2: solve inside G1 with the 10 subgroup moves, guided by the combined
//   (coord, slice-edge, corner-parity) prune tables; for each phase-1 prefix the
//   shortest phase-2 completion is tried first.
// - After a first solution of length L is found, the search keeps going for
//   shorter ones until the fixed per-cube node budget is spent, so solutions are
//   as short as the budget allows. The house baseline stops at its first
//   solution (typically 22 moves); the extra search is what beats it.
// - Every solution is replayed on the scrambled cube and verified solved before
//   it is written out.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
const FACES = 'URFDLB';
// Six face turns, clockwise quarter turns, as cubie permutations/orientation deltas.
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
// (Move definitions per the kit's generator/subject/cube.mjs.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// The 18 moves: move m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
// Composed move tables MV[m] = {cp, co, ep, eo}: applying m to a state S gives
// newCp[to] = S.cp[cp[to]], newCo[to] = (S.co[cp[to]] + co[to]) % 3, same for edges.
function composeMove(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = a.cp[b.cp[to]]; co[to] = (a.co[b.cp[to]] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = a.ep[b.ep[to]]; eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
const MV = [];
for (let f = 0; f < 6; f++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let pw = 0; pw < 3; pw++) { cur = composeMove(cur, BASIC[f]); MV.push(cur); }
}
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// The 10 phase-2 (subgroup) moves: U U2 U' D D2 D' R2 L2 F2 B2.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
// P2PARFLIP[s] = 1 when phase-2 move slot s is a quarter turn of U or D
// (those flip the corner permutation's parity; half turns do not).
const P2PARFLIP = [1, 0, 1, 1, 0, 1, 0, 0, 0, 0];
// IS_P2[m] = 1 when move m is one of the 10 subgroup moves.
const IS_P2 = new Uint8Array(18);
for (const m of P2MOVES) IS_P2[m] = 1;

// Facelet layout (Kociemba order U R F D L B, 9 facelets each, row by row).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function applyMoveTo(st, m) {
  const M = MV[m];
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let to = 0; to < 8; to++) { ncp[to] = st.cp[M.cp[to]]; nco[to] = (st.co[M.cp[to]] + M.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { nep[to] = st.ep[M.ep[to]]; neo[to] = (st.eo[M.ep[to]] + M.eo[to]) % 2; }
  return { cp: ncp, co: nco, ep: nep, eo: neo };
}
function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const BINOM = [];
for (let n = 0; n <= 12; n++) { BINOM.push(new Array(13).fill(0)); BINOM[n][0] = 1; for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k]; }

function permToIndex(p) {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[p.length - 1 - i];
  }
  return idx;
}
function permParity(p) {
  let par = 0;
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) par ^= 1;
  return par;
}
function indexToPerm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    p[i] = avail.splice(c, 1)[0];
  }
  return p;
}
function combToIndex(pos) { // pos: 4 sorted positions of the slice edges
  return BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4];
}
function indexToComb(idx) {
  let p3 = 3; while (p3 < 11 && BINOM[p3 + 1][4] <= idx) p3++;
  idx -= BINOM[p3][4];
  let p2 = 2; while (p2 < 10 && BINOM[p2 + 1][3] <= idx) p2++;
  idx -= BINOM[p2][3];
  let p1 = 1; while (p1 < 9 && BINOM[p1 + 1][2] <= idx) p1++;
  idx -= BINOM[p1][2];
  return [idx, p1, p2, p3]; // C[p0][1] = p0
}
function twistCoord(co) { let v = 0; for (let i = 0; i < 7; i++) v += co[i] * POW3[i]; return v; }
function flipCoord(eo) { let v = 0; for (let i = 0; i < 11; i++) v |= eo[i] << i; return v; }
function sliceCoords(ep) {
  const pos = [], vals = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { pos.push(i); vals.push(ep[i] - 8); }
  // Slice combination, encoded so the solved state (slice edges in positions
  // 8,9,10,11) is 0: raw combinadic index of [8,9,10,11] is 494.
  const comb = 494 - combToIndex(pos);
  let perm = 0;
  for (let i = 0; i < 4; i++) { let c = 0; for (let j = i + 1; j < 4; j++) if (vals[j] < vals[i]) c++; perm += c * FACT[3 - i]; }
  return comb * 24 + perm;
}

// ---------------------------------------------------------------- tables
const N_FLIP = 2048, N_TWIST = 2187, N_FRTOBR = 11880, N_CP = 40320, N_UD = 40320;
const flipMove = new Uint16Array(N_FLIP * 18);
const twistMove = new Uint16Array(N_TWIST * 18);
const frToBrMove = new Uint16Array(N_FRTOBR * 18);
const sliceMove = new Uint16Array(495 * 18);
const cornerMove2 = new Uint16Array(N_CP * 10);
const udMove2 = new Uint16Array(N_UD * 10);
const sliceMove2 = new Uint8Array(24 * 10);
// Combined prune tables (BFS distances in the move set of each phase).
const sliceFlipPrun = new Int8Array(495 * N_FLIP).fill(-1);
const sliceTwistPrun = new Int8Array(495 * N_TWIST).fill(-1);
const sliceURtoDFParity = new Int8Array(N_UD * 24 * 2).fill(-1);
const sliceURFtoDLFParity = new Int8Array(N_CP * 24 * 2).fill(-1);

function buildTables() {
  for (let v = 0; v < N_FLIP; v++) {
    const eo = new Array(12);
    let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (v >> i) & 1; sum += eo[i]; }
    eo[11] = sum & 1;
    for (let m = 0; m < 18; m++) {
      const M = MV[m];
      let nv = 0;
      for (let to = 0; to < 11; to++) if ((eo[M.ep[to]] + M.eo[to]) % 2) nv |= 1 << to;
      flipMove[v * 18 + m] = nv;
    }
  }
  for (let v = 0; v < N_TWIST; v++) {
    const co = new Array(8);
    let rem = v, sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = rem % 3; rem = (rem / 3) | 0; sum += co[i]; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const M = MV[m];
      let nv = 0, mul = 1;
      for (let to = 0; to < 7; to++) { nv += ((co[M.cp[to]] + M.co[to]) % 3) * mul; mul *= 3; }
      twistMove[v * 18 + m] = nv;
    }
  }
  for (let v = 0; v < N_FRTOBR; v++) {
    const comb = (v / 24) | 0, perm = v % 24;
    const pos = indexToComb(494 - comb);
    const svals = indexToPerm(perm, 4);
    const ep = new Array(12);
    let u = 0;
    for (let i = 0; i < 12; i++) ep[i] = -1;
    for (let k = 0; k < 4; k++) ep[pos[k]] = 8 + svals[k];
    for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = u++;
    for (let m = 0; m < 18; m++) {
      const M = MV[m];
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[M.ep[to]];
      frToBrMove[v * 18 + m] = sliceCoords(nep);
    }
  }
  for (let s = 0; s < 495; s++) for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = (frToBrMove[(s * 24) * 18 + m] / 24) | 0;
  for (let v = 0; v < N_CP; v++) {
    const cp = indexToPerm(v, 8);
    for (let s = 0; s < 10; s++) {
      const M = MV[P2MOVES[s]];
      const ncp = new Array(8);
      for (let to = 0; to < 8; to++) ncp[to] = cp[M.cp[to]];
      cornerMove2[v * 10 + s] = permToIndex(ncp);
    }
  }
  for (let v = 0; v < N_UD; v++) {
    const ud = indexToPerm(v, 8);
    const ep = ud.concat([8, 9, 10, 11]);
    for (let s = 0; s < 10; s++) {
      const M = MV[P2MOVES[s]];
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[M.ep[to]];
      udMove2[v * 10 + s] = permToIndex(nep.slice(0, 8));
    }
  }
  for (let v = 0; v < 24; v++) {
    const svals = indexToPerm(v, 4);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8 + svals[0], 8 + svals[1], 8 + svals[2], 8 + svals[3]];
    for (let s = 0; s < 10; s++) {
      const M = MV[P2MOVES[s]];
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[M.ep[to]];
      sliceMove2[v * 10 + s] = sliceCoords(nep) % 24;
    }
  }
  // Prune tables by BFS.
  const bfs = (nextFn, prun, n) => {
    const q = new Int32Array(n);
    let qh = 0, qt = 0;
    prun[0] = 0; q[qt++] = 0;
    while (qh < qt) {
      const cur = q[qh++], d = prun[cur];
      const nxts = nextFn(cur);
      for (let k = 0; k < nxts.length; k++) {
        const nxt = nxts[k];
        if (prun[nxt] < 0) { prun[nxt] = d + 1; q[qt++] = nxt; }
      }
    }
    return qt;
  };
  bfs((cur) => {
    const slice = (cur / N_FLIP) | 0, flip = cur % N_FLIP, out = new Array(18);
    for (let m = 0; m < 18; m++) out[m] = sliceMove[slice * 18 + m] * N_FLIP + flipMove[flip * 18 + m];
    return out;
  }, sliceFlipPrun, 495 * N_FLIP);
  bfs((cur) => {
    const slice = (cur / N_TWIST) | 0, twist = cur % N_TWIST, out = new Array(18);
    for (let m = 0; m < 18; m++) out[m] = sliceMove[slice * 18 + m] * N_TWIST + twistMove[twist * 18 + m];
    return out;
  }, sliceTwistPrun, 495 * N_TWIST);
  bfs((cur) => {
    const par = cur & 1, sp = (cur >> 1) % 24, ud = (cur / 48) | 0, out = new Array(10);
    for (let s = 0; s < 10; s++) out[s] = (udMove2[ud * 10 + s] * 24 + sliceMove2[sp * 10 + s]) * 2 + (par ^ P2PARFLIP[s]);
    return out;
  }, sliceURtoDFParity, N_UD * 24 * 2);
  bfs((cur) => {
    const par = cur & 1, sp = (cur >> 1) % 24, cp = (cur / 48) | 0, out = new Array(10);
    for (let s = 0; s < 10; s++) out[s] = (cornerMove2[cp * 10 + s] * 24 + sliceMove2[sp * 10 + s]) * 2 + (par ^ P2PARFLIP[s]);
    return out;
  }, sliceURFtoDLFParity, N_CP * 24 * 2);
}

const dist1 = (flip, twist, slice) => {
  const a = sliceFlipPrun[slice * N_FLIP + flip];
  const b = sliceTwistPrun[slice * N_TWIST + twist];
  return a > b ? a : b;
};
const dist2 = (cp, ud, sp, par) => {
  const a = sliceURtoDFParity[(ud * 24 + sp) * 2 + par];
  const b = sliceURFtoDLFParity[(cp * 24 + sp) * 2 + par];
  return a > b ? a : b;
};

// ---------------------------------------------------------------- search
const ABORT = { abort: true };
let nodes = 0;
let nodeLimit = 0;
const path = new Int8Array(32);
let initSt = null;
let best = null;
let bestLen = 25;

function stateAtDepth(d1) {
  let st = { cp: initSt.cp.slice(), co: initSt.co.slice(), ep: initSt.ep.slice(), eo: initSt.eo.slice() };
  for (let i = 0; i < d1; i++) st = applyMoveTo(st, path[i]);
  return st;
}

function phase2(depth, togo, cp, ud, sp, par, lastFace) {
  if (++nodes > nodeLimit) throw ABORT;
  if (togo === 0) return dist2(cp, ud, sp, par) === 0;
  if (dist2(cp, ud, sp, par) > togo) return false;
  for (let s = 0; s < 10; s++) {
    const m = P2MOVES[s];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === OPP[lastFace] && face < lastFace) continue;
    path[depth] = m;
    if (phase2(depth + 1, togo - 1, cornerMove2[cp * 10 + s], udMove2[ud * 10 + s], sliceMove2[sp * 10 + s], par ^ P2PARFLIP[s], face)) return true;
  }
  return false;
}

function startPhase2(d1) {
  const st = stateAtDepth(d1);
  const cp = permToIndex(st.cp);
  const ud = permToIndex(st.ep.slice(0, 8));
  const sp = sliceCoords(st.ep) % 24;
  const par = permParity(st.cp);
  const last = d1 === 0 ? -1 : (path[d1 - 1] / 3) | 0;
  const d2min = dist2(cp, ud, sp, par);
  for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
    if (phase2(d1, d2, cp, ud, sp, par, last)) {
      best = Array.from(path.slice(0, d1 + d2));
      bestLen = d1 + d2;
      return;
    }
  }
}

function phase1(depth, togo, flip, twist, slice, lastFace) {
  if (++nodes > nodeLimit) throw ABORT;
  if (togo === 0) {
    if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IS_P2[path[depth - 1]])) startPhase2(depth);
    return;
  }
  if (dist1(flip, twist, slice) > togo) return;
  const flipBase = flip * 18, twistBase = twist * 18, sliceBase = slice * 18;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === OPP[lastFace] && face < lastFace) continue;
    path[depth] = m;
    phase1(depth + 1, togo - 1, flipMove[flipBase + m], twistMove[twistBase + m], sliceMove[sliceBase + m], face);
    if (bestLen <= depth + 1) return; // a shorter solution already found; deeper prefixes cannot beat it
  }
}

// Per-cube node budget. The search keeps improving until the budget is spent.
const NODE_BUDGET = 25000000;

function solveCube(st) {
  initSt = st;
  const flip = flipCoord(st.eo), twist = twistCoord(st.co), frtbr = sliceCoords(st.ep);
  if (flip === 0 && twist === 0 && frtbr === 0 && isSolved(st)) return [];
  best = null;
  bestLen = 25;
  nodes = 0;
  nodeLimit = NODE_BUDGET;
  try {
    for (let d1 = 0; d1 < bestLen; d1++) phase1(0, d1, flip, twist, (frtbr / 24) | 0, -1);
  } catch (e) {
    if (e !== ABORT) throw e;
  }
  if (best === null) {
    // Last resort: one deep pass with a large budget.
    bestLen = 25;
    nodes = 0;
    nodeLimit = 40000000;
    try {
      for (let d1 = 0; d1 < bestLen; d1++) phase1(0, d1, flip, twist, (frtbr / 24) | 0, -1);
    } catch (e) {
      if (e !== ABORT) throw e;
    }
  }
  return best;
}

// ---------------------------------------------------------------- main
buildTables();
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const st = parseFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (st === null) throw new Error(`${id}/cube.txt names no cube`);
  let moves = solveCube(st);
  // Validate by replaying; never write an unsolved answer if a valid one exists.
  if (moves !== null) {
    let cur = st;
    for (const m of moves) cur = applyMoveTo(cur, m);
    if (!isSolved(cur)) moves = null;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves === null ? '\n' : moves.map(moveName).join(' ') + '\n');
}
