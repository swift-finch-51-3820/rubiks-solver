// rubiks-solver — a two-phase (Kociemba) Rubik's Cube solver, an entry for
// make.fun's "Build the best Rubik's Cube solver" (rubiks-cube-solver-01-run-20261206).
//
// The program reads every instance of a set (directories i001..i010 under the
// input directory, each holding cube.txt: a 54-letter facelet string in
// Kociemba's order, faces U, R, F, D, L, B) and writes each answer as
// solution.txt in the output directory: a move string in the half-turn metric
// (U, U2 and U' each count one move).
//
// Method: two-phase search. Phase 1 brings the cube into the subgroup
// G1 = <U, D, R2, L2, F2, B2> — corner twist 0, edge flip 0, the four slice
// edges in the middle layer — by IDA* over the twist / flip / slice
// coordinates, guided by three BFS pruning tables: (twist x slice),
// (flip x slice) and (twist x flip). Phase 2 solves inside G1 by IDA* over
// the corner-permutation / edge-permutation / slice-permutation coordinates
// with two more pruning tables and a small per-endpoint node budget.
// Every cube is attacked from three views — the cube itself, its inverse and
// one whole-cube rotation conjugate (rotX) — with a fixed deterministic node
// budget split 40 / 35 / 25 between them and the best solution so far passed
// on as the bar each later view must beat. Every candidate is verified
// against the original cube before it is accepted.
//
// All budgets are node counts, never the clock, and nothing here reads the
// time, the environment or any randomness: two runs write identical bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB and edges
// UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR, numbered so; faces
// U, R, F, D, L, B numbered 0..5. A move is face * 3 + power, power 0 a
// clockwise quarter turn, 1 a half turn, 2 a counter-clockwise quarter turn.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function identityCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

function copyInto(from, to) {
  for (let i = 0; i < 8; i++) {
    to.cp[i] = from.cp[i];
    to.co[i] = from.co[i];
  }
  for (let i = 0; i < 12; i++) {
    to.ep[i] = from.ep[i];
    to.eo[i] = from.eo[i];
  }
}

// out = a * b: the arrangement a, then arrangement b's turns applied to it
// (the subject's multiply: out.cp[to] = a.cp[b.cp[to]], orientations add).
function mulInto(a, b, out) {
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    out.cp[to] = a.cp[from];
    out.co[to] = (a.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    out.ep[to] = a.ep[from];
    out.eo[to] = (a.eo[from] + b.eo[to]) % 2;
  }
  return out;
}

function mul(a, b) {
  return mulInto(a, b, identityCube());
}

// The 18 moves as cubie cubes: MOVE_CUBES[face * 3 + power].
const MOVE_CUBES = [];
for (let face = 0; face < 6; face++) {
  let c = identityCube();
  for (let power = 0; power < 3; power++) {
    c = mul(c, BASIC[face]);
    MOVE_CUBES.push(cloneCube(c));
  }
}

function applyMove(c, m) {
  return mul(c, MOVE_CUBES[m]);
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// The inverse arrangement: inv * c and c * inv are both the identity.
function inverseCube(c) {
  const inv = identityCube();
  for (let i = 0; i < 8; i++) inv.cp[c.cp[i]] = i;
  for (let to = 0; to < 8; to++) inv.co[to] = (3 - c.co[inv.cp[to]]) % 3;
  for (let i = 0; i < 12; i++) inv.ep[c.ep[i]] = i;
  for (let to = 0; to < 12; to++) inv.eo[to] = c.eo[inv.ep[to]];
  return inv;
}

// ---------------------------------------------------------------------------
// Facelet strings. Facelet index = face * 9 + (row * 3 + col), each face read
// row by row as seen from outside with U up (F at the bottom of U's picture,
// F at the top of D's).
// ---------------------------------------------------------------------------

const fl = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a facelet string names, or null when it names none.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. twist: corner orientation in base 3 (first 7 corners), 0..2186.
// flip: edge orientation in base 2 (first 11 edges), 0..2047. slice: the
// combination of the 4 positions the slice edges (8..11) occupy, 0..494, in
// combinatorial number system order; the solved combination (positions
// 8, 9, 10, 11) is SLICE_GOAL. Permutations use Lehmer (factorial) codes.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    BINOM[n].push(k === 0 ? 1 : n === 0 ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
  }
}

function getTwist(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function setTwist(t) {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

function getFlip(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}

function setFlip(f) {
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    sum += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = sum % 2;
  return eo;
}

function getSlice(ep) {
  let idx = 0;
  let k = 0;
  for (let j = 0; j < 12; j++) {
    if (ep[j] >= 8) {
      idx += BINOM[j][k + 1];
      k++;
    }
  }
  return idx;
}

// The 4 slice positions (ascending) a slice coordinate names.
function slicePositions(idx) {
  const pos = [0, 0, 0, 0];
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (BINOM[p + 1][k] <= idx) p++;
    pos[k - 1] = p;
    idx -= BINOM[p][k];
  }
  return pos;
}

const SLICE_GOAL = getSlice([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

// The order of the slice edges among their positions, as a Lehmer code 0..23.
function getSlicePerm(ep) {
  const seq = [];
  for (let j = 0; j < 12; j++) if (ep[j] >= 8) seq.push(ep[j] - 8);
  return permIndex(seq);
}

function permIndex(a) {
  let idx = 0;
  const n = a.length;
  for (let i = 0; i < n - 1; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) cnt++;
    idx += cnt * FACT[n - 1 - i];
  }
  return idx;
}

function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    out.push(avail.splice(d, 1)[0]);
  }
  return out;
}

function getCornerPerm(cp) {
  return permIndex(cp);
}

function getEdgePerm(ep) {
  return permIndex(ep.slice(0, 8));
}

// ---------------------------------------------------------------------------
// Move tables and pruning tables, all generated at startup from the cubie
// model (nothing is shipped but this source). A coordinate's next value under
// a move depends only on the coordinate itself, so each table is built by
// composing a representative arrangement with the move's own arrays.
// ---------------------------------------------------------------------------

// The moves phase 2 may use: U, U2, U', R2, F2, D, D2, D', L2, B2.
const P2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

const MOVE_FACE = [];
for (let m = 0; m < 18; m++) MOVE_FACE.push((m / 3) | 0);

// Canonical move order: never the same face twice in a row, and opposite
// faces (face and face + 3, same axis) only in increasing face order, which
// also rules out the f, opp(f), f sandwich. ALLOWED[prevFace + 1] lists the
// moves that may follow prevFace (-1: the first move) under these rules;
// ALLOWED2 does the same for phase 2, as indices into P2_MOVES.
function allowedMoves(prevFace, moves) {
  const out = [];
  for (const m of moves) {
    const face = MOVE_FACE[m];
    if (face === prevFace) continue;
    if (prevFace >= 0 && face % 3 === prevFace % 3 && face < prevFace) continue;
    out.push(m);
  }
  return out;
}
const ALLOWED = [];
const ALLOWED2 = [];
for (let prev = -1; prev < 6; prev++) {
  ALLOWED.push(allowedMoves(prev, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]));
  ALLOWED2.push(allowedMoves(prev, P2_MOVES).map((m) => P2_MOVES.indexOf(m)));
}

let twistMove; // 2187 x 18
let flipMove; // 2048 x 18
let sliceMove; // 495 x 18
let cornerMove; // 40320 x 18
let cornerMoveP2; // 40320 x 10, cornerMove reindexed by P2_MOVES
let edgeMoveP2; // 40320 x 10: permutation of the 8 U/D edges, phase-2 moves
let slicePermMove; // 24 x 10: order of the slice edges, phase-2 moves

let pruneTS; // (twist, slice) -> moves to twist 0 with slice home
let pruneFS; // (flip, slice) -> moves to flip 0 with slice home
let pruneTF; // (twist, flip) -> moves to twist 0 and flip 0
let pruneC2; // (cornerPerm, slicePerm) -> phase-2 moves to both home
let pruneE2; // (edgePerm, slicePerm) -> phase-2 moves to both home

function buildMoveTables() {
  const mcp = MOVE_CUBES.map((c) => c.cp);
  const mco = MOVE_CUBES.map((c) => c.co);
  const mep = MOVE_CUBES.map((c) => c.ep);
  const meo = MOVE_CUBES.map((c) => c.eo);

  twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = setTwist(t);
    const nco = new Array(8);
    for (let m = 0; m < 18; m++) {
      const mc = mcp[m];
      const mo = mco[m];
      for (let to = 0; to < 8; to++) nco[to] = (co[mc[to]] + mo[to]) % 3;
      twistMove[t * 18 + m] = getTwist(nco);
    }
  }

  flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = setFlip(f);
    const neo = new Array(12);
    for (let m = 0; m < 18; m++) {
      const me = mep[m];
      const mo = meo[m];
      for (let to = 0; to < 12; to++) neo[to] = (eo[me[to]] + mo[to]) % 2;
      flipMove[f * 18 + m] = getFlip(neo);
    }
  }

  sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const pos = slicePositions(s);
    const ep = new Array(12);
    let fill = 0;
    for (let j = 0; j < 12; j++) {
      const k = pos.indexOf(j);
      ep[j] = k >= 0 ? 8 + k : fill++;
    }
    const nep = new Array(12);
    for (let m = 0; m < 18; m++) {
      const me = mep[m];
      for (let to = 0; to < 12; to++) nep[to] = ep[me[to]];
      sliceMove[s * 18 + m] = getSlice(nep);
    }
  }

  cornerMove = new Uint16Array(40320 * 18);
  for (let c = 0; c < 40320; c++) {
    const cp = permFromIndex(c, 8);
    const ncp = new Array(8);
    for (let m = 0; m < 18; m++) {
      const mc = mcp[m];
      for (let to = 0; to < 8; to++) ncp[to] = cp[mc[to]];
      cornerMove[c * 18 + m] = permIndex(ncp);
    }
  }

  cornerMoveP2 = new Uint16Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    for (let k = 0; k < 10; k++) cornerMoveP2[c * 10 + k] = cornerMove[c * 18 + P2_MOVES[k]];
  }

  edgeMoveP2 = new Uint16Array(40320 * 10);
  slicePermMove = new Uint16Array(24 * 10);
  {
    const nep = new Array(12);
    for (let e = 0; e < 40320; e++) {
      const ep = permFromIndex(e, 8).concat([8, 9, 10, 11]);
      for (let k = 0; k < 10; k++) {
        const me = mep[P2_MOVES[k]];
        for (let to = 0; to < 12; to++) nep[to] = ep[me[to]];
        edgeMoveP2[e * 10 + k] = permIndex(nep.slice(0, 8));
      }
    }
    for (let s = 0; s < 24; s++) {
      const order = permFromIndex(s, 4);
      const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8 + order[0], 8 + order[1], 8 + order[2], 8 + order[3]];
      for (let k = 0; k < 10; k++) {
        const me = mep[P2_MOVES[k]];
        for (let to = 0; to < 12; to++) nep[to] = ep[me[to]];
        slicePermMove[s * 10 + k] = getSlicePerm(nep);
      }
    }
  }
}

// Breadth-first distances over a pair of coordinates: state (a, b) lives at
// a * dimB + b, and move k sends a through tableA and b through tableB.
function bfsPrune(size, root, dimB, tableA, tableB, kMoves) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[root] = 0;
  queue[tail++] = root;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / dimB) | 0;
    const b = cur - a * dimB;
    const d = dist[cur] + 1;
    const ab = a * kMoves;
    const bb = b * kMoves;
    for (let k = 0; k < kMoves; k++) {
      const nidx = tableA[ab + k] * dimB + tableB[bb + k];
      if (dist[nidx] === 255) {
        dist[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  return dist;
}

function buildPruneTables() {
  pruneTS = bfsPrune(2187 * 495, SLICE_GOAL, 495, twistMove, sliceMove, 18);
  pruneFS = bfsPrune(2048 * 495, SLICE_GOAL, 495, flipMove, sliceMove, 18);
  pruneTF = bfsPrune(2187 * 2048, 0, 2048, twistMove, flipMove, 18);
  pruneC2 = bfsPrune(40320 * 24, 0, 24, cornerMoveP2, slicePermMove, 10);
  pruneE2 = bfsPrune(40320 * 24, 0, 24, edgeMoveP2, slicePermMove, 10);
}

// ---------------------------------------------------------------------------
// Search. Phase 1: IDA* over (twist, flip, slice) to the G1 goal, pruning
// with the max of the three phase-1 tables and canonical move ordering (no
// face twice in a row; opposite faces only in increasing face order). Each
// endpoint is handed to phase 2: IDA* over (cornerPerm, edgePerm, slicePerm)
// with the max of the two phase-2 tables, a depth cap of lb2 + slack and a
// small per-endpoint node budget. All counters count nodes, never time.
// ---------------------------------------------------------------------------

const NODE_BUDGET_PER_CUBE = 2000000;
const VIEW_BUDGETS = [800000, 700000, 500000]; // identity, inverse, rotX
const P2_NODE_BUDGET = 20000;
const P2_SLACK = 2;
const PERFECT = 14; // 14 moves scores the maximum on any par (14..16)

const VIEW_OUT = {};
const EP_OUT = {};

function solveView(viewCube, nodeLimit, bestLenIn, p2Budget, p2Slack) {
  const view = { n: 0, limit: nodeLimit };
  let ep = null;
  let bestLen = bestLenIn;
  let bestMoves = null;
  const path = [];
  const path2 = [];

  function dfs2(cn, ed, sp, depth, bound, lastFace) {
    if (cn === 0 && ed === 0 && sp === 0) return true;
    if (depth === bound) return false;
    const allowed = ALLOWED2[lastFace + 1];
    for (let ai = 0; ai < allowed.length; ai++) {
      const k = allowed[ai];
      const ncn = cornerMoveP2[cn * 10 + k];
      const ned = edgeMoveP2[ed * 10 + k];
      const nsp = slicePermMove[sp * 10 + k];
      const h = Math.max(pruneC2[ncn * 24 + nsp], pruneE2[ned * 24 + nsp]);
      if (depth + 1 + h > bound) continue;
      if (ep !== null && ++ep.n > ep.limit) throw EP_OUT;
      if (++view.n > view.limit) throw VIEW_OUT;
      path2.push(P2_MOVES[k]);
      if (dfs2(ncn, ned, nsp, depth + 1, bound, MOVE_FACE[P2_MOVES[k]])) return true;
      path2.pop();
    }
    return false;
  }

  const scratchA = identityCube();
  const scratchB = identityCube();

  function onEndpoint(depth) {
    // Rebuild the endpoint's cubie state from the phase-1 path, in scratch.
    copyInto(viewCube, scratchA);
    let cur = scratchA;
    let nxt = scratchB;
    for (const m of path) {
      mulInto(cur, MOVE_CUBES[m], nxt);
      const t = cur;
      cur = nxt;
      nxt = t;
    }
    const st = cur;
    const cn = getCornerPerm(st.cp);
    const ed = getEdgePerm(st.ep);
    const sp = getSlicePerm(st.ep);
    const lb2 = Math.max(pruneC2[cn * 24 + sp], pruneE2[ed * 24 + sp]);
    if (depth + lb2 >= bestLen) return;
    const limit2 = Math.min(bestLen - depth - 1, lb2 + p2Slack);
    ep = { n: 0, limit: p2Budget };
    try {
      for (let b2 = lb2; b2 <= limit2; b2++) {
        path2.length = 0;
        if (dfs2(cn, ed, sp, 0, b2, -1)) {
          bestLen = depth + path2.length;
          bestMoves = path.concat(path2);
          break;
        }
      }
    } catch (e) {
      if (e !== EP_OUT) throw e;
    } finally {
      ep = null;
    }
  }

  function dfs1(tw, fl, sl, depth, bound, lastFace) {
    if (depth === bound) {
      if (tw === 0 && fl === 0 && sl === SLICE_GOAL) onEndpoint(depth);
      return;
    }
    const allowed = ALLOWED[lastFace + 1];
    for (let ai = 0; ai < allowed.length; ai++) {
      const m = allowed[ai];
      const ntw = twistMove[tw * 18 + m];
      const nfl = flipMove[fl * 18 + m];
      const nsl = sliceMove[sl * 18 + m];
      const h = Math.max(
        pruneTS[ntw * 495 + nsl],
        pruneFS[nfl * 495 + nsl],
        pruneTF[ntw * 2048 + nfl],
      );
      if (depth + 1 + h > bound) continue;
      if (ep !== null && ++ep.n > ep.limit) throw EP_OUT;
      if (++view.n > view.limit) throw VIEW_OUT;
      path.push(m);
      dfs1(ntw, nfl, nsl, depth + 1, bound, MOVE_FACE[m]);
      path.pop();
    }
  }

  const tw0 = getTwist(viewCube.co);
  const fl0 = getFlip(viewCube.eo);
  const sl0 = getSlice(viewCube.ep);
  const hStart = Math.max(
    pruneTS[tw0 * 495 + sl0],
    pruneFS[fl0 * 495 + sl0],
    pruneTF[tw0 * 2048 + fl0],
  );
  try {
    for (let bound = hStart; bound < bestLen; bound++) {
      dfs1(tw0, fl0, sl0, 0, bound, -1);
      if (bestLen <= PERFECT) break;
    }
  } catch (e) {
    if (e !== VIEW_OUT) throw e;
  }
  return bestMoves;
}

// ---------------------------------------------------------------------------
// The rotX view: the cube rotated a quarter turn about the R-L axis, at the
// facelet level. Facelet positions use 3D coordinates read off the net (U up,
// F at the bottom of U's picture and the top of D's); rotX sends
// (x, y, z) to (x, z, -y). A move made in the rotated frame turns the layer
// whose centre the rotation carried to that face, with the same power.
// ---------------------------------------------------------------------------

const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

function faceletPosNormal(idx) {
  const face = (idx / 9) | 0;
  const r = ((idx % 9) / 3) | 0;
  const c = idx % 3;
  let pos;
  if (face === 0) pos = [c - 1, 1, r - 1]; // U: F at the bottom of the picture
  else if (face === 1) pos = [1, 1 - r, 1 - c]; // R: F on the left of the picture
  else if (face === 2) pos = [c - 1, 1 - r, 1]; // F
  else if (face === 3) pos = [c - 1, -1, 1 - r]; // D: F at the top of the picture
  else if (face === 4) pos = [-1, 1 - r, c - 1]; // L: B on the left of the picture
  else pos = [1 - c, 1 - r, -1]; // B: R on the left of the picture
  return [pos, FACE_NORMALS[face]];
}

const rotXinvVec = ([x, y, z]) => [x, -z, y];

const ROTX_SRC = (() => {
  const byKey = new Map();
  for (let i = 0; i < 54; i++) {
    const [p, n] = faceletPosNormal(i);
    byKey.set(p.join(',') + '|' + n.join(','), i);
  }
  const src = new Array(54);
  for (let t = 0; t < 54; t++) {
    const [p, n] = faceletPosNormal(t);
    src[t] = byKey.get(rotXinvVec(p).join(',') + '|' + rotXinvVec(n).join(','));
  }
  return src;
})();

function rotateFaceletsX(s) {
  const out = new Array(54);
  for (let t = 0; t < 54; t++) out[t] = RENAME_X[s[ROTX_SRC[t]]];
  return out.join('');
}

// A physically rotated cube is described in the rotated frame: every sticker
// keeps the colour of its home face, and the rotation carries home faces
// F -> U, U -> B, B -> D, D -> F (R and L stay), so the letters are renamed
// by the same carrying to put the centres back in their places.
const RENAME_X = { U: 'B', R: 'R', F: 'U', D: 'F', L: 'L', B: 'D' };

// FACE_MAP_X[f'] = the original face a move on face f' of the rotated cube
// turns: the face whose centre the rotation carried to f'.
const FACE_MAP_X = FACE_NORMALS.map((n) => {
  const rn = rotXinvVec(n);
  return FACE_NORMALS.findIndex((m) => m[0] === rn[0] && m[1] === rn[1] && m[2] === rn[2]);
});

function invertSequence(ms) {
  const out = [];
  for (let i = ms.length - 1; i >= 0; i--) {
    const m = ms[i];
    out.push(m - (m % 3) + [2, 1, 0][m % 3]);
  }
  return out;
}

function rotXSequence(ms) {
  return ms.map((m) => FACE_MAP_X[(m / 3) | 0] * 3 + (m % 3));
}

function verify(cube, ms) {
  let st = cloneCube(cube);
  for (const m of ms) st = applyMove(st, m);
  return isSolved(st);
}

// Solve one cube (its facelet string) to the best move sequence found.
function solveCube(facelets) {
  const cube = fromFacelets(facelets);
  if (cube === null) return [];
  const views = [
    { cube, mapBack: (ms) => ms },
    { cube: inverseCube(cube), mapBack: invertSequence },
    { cube: fromFacelets(rotateFaceletsX(facelets)), mapBack: rotXSequence },
  ];
  let best = null;
  for (let v = 0; v < 3; v++) {
    if (views[v].cube === null) continue;
    const found = solveView(
      views[v].cube,
      VIEW_BUDGETS[v],
      best === null ? Infinity : best.length,
      P2_NODE_BUDGET,
      P2_SLACK,
    );
    if (found !== null) {
      const mapped = views[v].mapBack(found);
      if (verify(cube, mapped) && (best === null || mapped.length < best.length)) {
        best = mapped;
        if (best.length <= PERFECT) break;
      }
    }
  }
  if (best === null) {
    // Safety net with far larger deterministic budgets; the search above is
    // expected always to find a solution long before this is needed.
    const found = solveView(cube, 6000000, Infinity, 200000, 4);
    if (found !== null && verify(cube, found)) best = found;
  }
  return best === null ? [] : best;
}

// ---------------------------------------------------------------------------
// Main run: build the tables once, then answer every instance of the set.
// ---------------------------------------------------------------------------

function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

buildMoveTables();
buildPruneTables();

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(INPUT_DIR).sort()) {
  const s = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(s);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
