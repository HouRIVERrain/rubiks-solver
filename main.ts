// Rubik's Cube solver for make.fun rubiks-cube-solver-01.
//
// Approach: Kociemba's two-phase algorithm with an improving search.
// Phase 1 drives the cube into the subgroup G1 = <U, D, R2, F2, L2, B2>
// (corner twist 0, edge flip 0, UD-slice edges in the slice); phase 2
// solves inside G1. Instead of stopping at the first solution, the search
// keeps enumerating phase-1 prefixes and re-solving phase 2 against a
// shrinking total-length bound, so the answer improves the longer the
// (deterministic, node-counted) budget lasts. The same search also runs on
// the cube conjugated by whole-cube rotations that put the F/B or R/L axis
// in the U/D role, and on the inverse cube; the shortest verified solution
// wins. Budgets count search nodes, never the clock, so two runs on the
// same set write identical bytes.
//
// Everything is derived at startup from the cube's geometry: facelets are
// placed on integer 3D coordinates, face turns are 90-degree rotations of
// a layer, and the cubie moves, coordinate move tables and pruning tables
// are all computed from those rotations. No lookup data is shipped.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- geometry

const FACES = 'URFDLB';
// Outward normal of each face, faces in U R F D L B order.
const FACE_NORMAL = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];
const NORMAL_FACE = new Map(FACE_NORMAL.map((n, i) => [n.join(','), i]));

// Position of facelet (face, row, col) on the integer lattice, rows and
// columns as the face is read in the facelet string (U up for R F L B,
// F at the bottom of U's picture and at the top of D's).
function faceletPos(face, row, col) {
  switch (face) {
    case 0: return [col - 1, 1, row - 1];       // U
    case 1: return [1, 1 - row, 1 - col];       // R
    case 2: return [col - 1, 1 - row, 1];       // F
    case 3: return [col - 1, -1, 1 - row];      // D
    case 4: return [-1, 1 - row, col - 1];      // L
    default: return [1 - col, 1 - row, -1];     // B
  }
}

const FL_POS = [];
const FL_NOR = [];
const FL_INDEX = new Map();
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const i = f * 9 + r * 3 + c;
      FL_POS[i] = faceletPos(f, r, c);
      FL_NOR[i] = FACE_NORMAL[f];
      FL_INDEX.set(FL_POS[i].join(',') + '|' + FL_NOR[i].join(','), i);
    }
  }
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
// Rotate v by dir * 90 degrees about the axis-aligned unit vector n
// (right-hand rule): v' = n (n.v) + dir (n x v).
function rotAbout(v, n, dir) {
  const c = cross(n, v);
  const d = dot(n, v);
  return [n[0] * d + dir * c[0], n[1] * d + dir * c[1], n[2] * d + dir * c[2]];
}

// Facelet permutation of a clockwise quarter turn of `face` (clockwise as
// seen looking at the face from outside, i.e. -90 degrees about its
// outward normal): perm[i] is where the sticker at i moves to.
function faceTurnPerm(face) {
  const n = FACE_NORMAL[face];
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    if (dot(FL_POS[i], n) === 1) {
      const p = rotAbout(FL_POS[i], n, -1);
      const m = rotAbout(FL_NOR[i], n, -1);
      perm[i] = FL_INDEX.get(p.join(',') + '|' + m.join(','));
    } else {
      perm[i] = i;
    }
  }
  return perm;
}

// Facelet permutation of a whole-cube rotation by dir * 90 degrees about
// the axis-aligned unit vector n.
function wholeCubePerm(n, dir) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p = rotAbout(FL_POS[i], n, dir);
    const m = rotAbout(FL_NOR[i], n, dir);
    perm[i] = FL_INDEX.get(p.join(',') + '|' + m.join(','));
  }
  return perm;
}

// ------------------------------------------------------------------ cubies

// Corner positions URF UFL ULB UBR DFR DLF DBL DRB, edge positions
// UR UF UL UB DR DF DL DB FR FL BL BR, as lattice coordinates.
const CORNER_POS = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const EDGE_POS = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];

// The facelets at a cubie position, primary slot first. A corner's slots
// are ordered cyclically around the corner (seen from outside), starting
// with the U/D slot; an edge's primary slot is its U/D slot, or its F/B
// slot for the middle-layer edges. Orientation counts how far the
// cubie's primary sticker (its U/D sticker, or F/B sticker for slice
// edges) sits from the primary slot.
function slotsOf(pos, isCorner) {
  const idx = [];
  for (let i = 0; i < 54; i++) {
    if (FL_POS[i][0] === pos[0] && FL_POS[i][1] === pos[1] && FL_POS[i][2] === pos[2]) idx.push(i);
  }
  const primary = idx.findIndex((i) => {
    const n = FL_NOR[i];
    return isCorner || pos[1] !== 0 ? n[1] !== 0 : n[2] !== 0;
  });
  const first = idx[primary];
  const rest = idx.filter((_, k) => k !== primary);
  if (isCorner) {
    // Order the other two slots cyclically: sort by angle around the
    // corner axis, measured from the primary normal.
    const a = pos;
    const e1 = FL_NOR[first];
    const e2 = cross(a, e1);
    const ang = (i) => Math.atan2(dot(FL_NOR[i], e2), dot(FL_NOR[i], e1));
    rest.sort((x, y) => ang(x) - ang(y));
  }
  return [first, ...rest];
}

const CORNER_SLOTS = CORNER_POS.map((p) => slotsOf(p, true));
const EDGE_SLOTS = EDGE_POS.map((p) => slotsOf(p, false));
const CORNER_HOME = CORNER_SLOTS.map((s) => s.map((i) => FACES[NORMAL_FACE.get(FL_NOR[i].join(','))]));
const EDGE_HOME = EDGE_SLOTS.map((s) => s.map((i) => FACES[NORMAL_FACE.get(FL_NOR[i].join(','))]));

// Cubie state: cp/co for the 8 corners, ep/eo for the 12 edges.
// cp[i] is the cubie sitting at position i; co[i] its orientation.
function solvedCubie() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function cloneCubie(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
// state after applying cubie move m: cp'[i] = cp[m.cp[i]], orientations add.
function applyCubieMove(c, m) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = c.cp[m.cp[i]];
    co[i] = (c.co[m.cp[i]] + m.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = c.ep[m.ep[i]];
    eo[i] = (c.eo[m.ep[i]] + m.eo[i]) & 1;
  }
  return { cp, co, ep, eo };
}
function isSolvedCubie(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// The cubie move of a clockwise quarter turn of `face`, read off the
// geometry: position i receives the cubie whose position rotates into i,
// turned by however far its primary sticker rotated past slot 0.
function cubieMoveOf(face) {
  const n = FACE_NORMAL[face];
  const inLayer = (p) => dot(p, n) === 1;
  const m = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  const fill = (positions, slots, cpArr, coArr, mod) => {
    const posIndex = new Map(positions.map((p, i) => [p.join(','), i]));
    for (let i = 0; i < positions.length; i++) {
      const src = inLayer(positions[i]) ? rotAbout(positions[i], n, 1) : positions[i];
      const j = posIndex.get(src.join(','));
      cpArr[i] = j;
      const srcPrimary = FL_NOR[slots[j][0]];
      const moved = inLayer(positions[i]) ? rotAbout(srcPrimary, n, -1) : srcPrimary;
      let k = 0;
      while (FL_NOR[slots[i][k]].join(',') !== moved.join(',')) k++;
      coArr[i] = k % mod;
    }
  };
  fill(CORNER_POS, CORNER_SLOTS, m.cp, m.co, 3);
  fill(EDGE_POS, EDGE_SLOTS, m.ep, m.eo, 2);
  return m;
}

// 18 moves: face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = cubieMoveOf(f);
  const h = applyCubieMove(q, q);
  const t = applyCubieMove(h, q);
  MOVES.push(q, h, t);
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invertMove = (m) => ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3));

function cubieFromFacelets(s) {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  const c = solvedCubie();
  const cornerKey = new Map();
  CORNER_HOME.forEach((h, j) => {
    for (let k = 0; k < 3; k++) cornerKey.set(h[k] + h[(k + 1) % 3] + h[(k + 2) % 3], j);
  });
  const edgeKey = new Map();
  EDGE_HOME.forEach((h, j) => edgeKey.set(h[0] + h[1], j));
  const seenC = new Set();
  const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_SLOTS[i].map((x) => s[x]);
    let k = 0;
    while (k < 3 && cols[k] !== 'U' && cols[k] !== 'D') k++;
    if (k === 3) return null;
    const j = cornerKey.get(cols[k] + cols[(k + 1) % 3] + cols[(k + 2) % 3]);
    if (j === undefined || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = k;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_SLOTS[i][0]];
    const b = s[EDGE_SLOTS[i][1]];
    let j = edgeKey.get(a + b);
    let o = 0;
    if (j === undefined) {
      j = edgeKey.get(b + a);
      o = 1;
    }
    if (j === undefined || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

function faceletsOf(c) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) out[f * 9 + 4] = FACES[f];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_SLOTS[i][(n + c.co[i]) % 3]] = CORNER_HOME[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_SLOTS[i][(n + c.eo[i]) % 2]] = EDGE_HOME[c.ep[i]][n];
  }
  return out.join('');
}

function invertCubie(c) {
  const inv = solvedCubie();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

// ------------------------------------------------------------- coordinates

const N_TWIST = 2187;   // 3^7
const N_FLIP = 2048;    // 2^11
const N_SLICE = 495;    // C(12,4)
const N_CPERM = 40320;  // 8!
const N_EPERM = 40320;  // 8!
const N_SPERM = 24;     // 4!

const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [1];
  for (let k = 1; k <= n; k++) BINOM[n][k] = (BINOM[n - 1][k - 1] || 0) + (BINOM[n - 1][k] || 0);
}
const binom = (n, k) => (k < 0 || k > n ? 0 : BINOM[n][k]);

function twistOf(c) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + c.co[i];
  return t;
}
function flipOf(c) {
  let t = 0;
  for (let i = 10; i >= 0; i--) t = t * 2 + c.eo[i];
  return t;
}
// Colex rank of the four positions holding slice edges (cubies 8..11).
function sliceOf(c) {
  let rank = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (c.ep[i] >= 8) {
      k++;
      rank += binom(i, k);
    }
  }
  return rank;
}
const SLICE_SOLVED = (() => {
  let rank = 0;
  let k = 0;
  for (let i = 8; i < 12; i++) {
    k++;
    rank += binom(i, k);
  }
  return rank;
})();

function permRank(p) {
  let rank = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    rank = rank * (n - i) + smaller;
  }
  return rank;
}
function permUnrank(rank, n) {
  const p = new Array(n);
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let f = 1;
    for (let k = 2; k <= n - 1 - i; k++) f *= k;
    let d = Math.floor(rank / f);
    rank %= f;
    let j = -1;
    while (d >= 0) {
      j++;
      if (!used[j]) d--;
    }
    p[i] = j;
    used[j] = true;
  }
  return p;
}
const cpermOf = (c) => permRank(c.cp);
const epermOf = (c) => permRank(c.ep.slice(0, 8));
const spermOf = (c) => permRank(c.ep.slice(8).map((e) => e - 8));

// Representative cubies, one per coordinate value, for table building.
function cubieForTwist(t) {
  const c = solvedCubie();
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    c.co[i] = t % 3;
    sum += c.co[i];
    t = (t / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function cubieForFlip(t) {
  const c = solvedCubie();
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    c.eo[i] = t & 1;
    sum += c.eo[i];
    t >>= 1;
  }
  c.eo[11] = sum & 1;
  return c;
}
function cubieForSlice(rank) {
  const c = solvedCubie();
  const pos = [];
  let r = rank;
  for (let k = 4; k >= 1; k--) {
    let i = k - 1;
    while (binom(i + 1, k) <= r) i++;
    pos.push(i);
    r -= binom(i, k);
  }
  pos.reverse();
  const isSlice = new Set(pos);
  let s = 8;
  let u = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = isSlice.has(i) ? s++ : u++;
  return c;
}
function cubieForCperm(rank) {
  const c = solvedCubie();
  c.cp = permUnrank(rank, 8);
  return c;
}
function cubieForEperm(rank) {
  const c = solvedCubie();
  const p = permUnrank(rank, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
}
function cubieForSperm(rank) {
  const c = solvedCubie();
  const p = permUnrank(rank, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
  return c;
}

// Phase-2 moves: U, D in all powers; R, F, L, B as half turns only.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

const twistMove = new Int32Array(N_TWIST * 18);
const flipMove = new Int32Array(N_FLIP * 18);
const sliceMove = new Int32Array(N_SLICE * 18);
const cpermMove = new Int32Array(N_CPERM * 10);
const epermMove = new Int32Array(N_EPERM * 10);
const spermMove = new Int32Array(N_SPERM * 10);

function buildMoveTables() {
  for (let t = 0; t < N_TWIST; t++) {
    const c = cubieForTwist(t);
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(applyCubieMove(c, MOVES[m]));
  }
  for (let t = 0; t < N_FLIP; t++) {
    const c = cubieForFlip(t);
    for (let m = 0; m < 18; m++) flipMove[t * 18 + m] = flipOf(applyCubieMove(c, MOVES[m]));
  }
  for (let t = 0; t < N_SLICE; t++) {
    const c = cubieForSlice(t);
    for (let m = 0; m < 18; m++) sliceMove[t * 18 + m] = sliceOf(applyCubieMove(c, MOVES[m]));
  }
  for (let t = 0; t < N_CPERM; t++) {
    const c = cubieForCperm(t);
    for (let k = 0; k < 10; k++) cpermMove[t * 10 + k] = cpermOf(applyCubieMove(c, MOVES[P2_MOVES[k]]));
  }
  for (let t = 0; t < N_EPERM; t++) {
    const c = cubieForEperm(t);
    for (let k = 0; k < 10; k++) epermMove[t * 10 + k] = epermOf(applyCubieMove(c, MOVES[P2_MOVES[k]]));
  }
  for (let t = 0; t < N_SPERM; t++) {
    const c = cubieForSperm(t);
    for (let k = 0; k < 10; k++) spermMove[t * 10 + k] = spermOf(applyCubieMove(c, MOVES[P2_MOVES[k]]));
  }
}

// Pruning tables by breadth-first search from the solved coordinate.
function bfsPrune(sizeA, sizeB, moveA, moveB, strideA, strideB, moves, startA, startB) {
  const table = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0;
  let tail = 0;
  const start = startA * sizeB + startB;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur % sizeB;
    const d = table[cur] + 1;
    for (const m of moves) {
      const na = moveA[a * strideA + m];
      const nb = moveB[b * strideB + m];
      const nidx = na * sizeB + nb;
      if (table[nidx] < 0) {
        table[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  return table;
}

let pruneTwistSlice;
let pruneFlipSlice;
let pruneCpermSperm;
let pruneEpermSperm;
const ALL_MOVES = [...Array(18).keys()];
const P2_IDX = [...Array(10).keys()];

function buildPruningTables() {
  pruneTwistSlice = bfsPrune(N_TWIST, N_SLICE, twistMove, sliceMove, 18, 18, ALL_MOVES, 0, SLICE_SOLVED);
  pruneFlipSlice = bfsPrune(N_FLIP, N_SLICE, flipMove, sliceMove, 18, 18, ALL_MOVES, 0, SLICE_SOLVED);
  pruneCpermSperm = bfsPrune(N_CPERM, N_SPERM, cpermMove, spermMove, 10, 10, P2_IDX, 0, 0);
  pruneEpermSperm = bfsPrune(N_EPERM, N_SPERM, epermMove, spermMove, 10, 10, P2_IDX, 0, 0);
}

// ------------------------------------------------------------------ search

const faceOf = (m) => (m / 3) | 0;
const axisOf = (m) => faceOf(m) % 3;

// Move-order pruning shared by both phases: never turn the same face
// twice in a row, and turn opposite faces in canonical order only
// (opposite turns commute, so every solution has an equally short
// canonical form).
function moveAllowed(m, prev) {
  if (prev < 0) return true;
  if (faceOf(m) === faceOf(prev)) return false;
  if (axisOf(m) === axisOf(prev) && faceOf(m) < faceOf(prev)) return false;
  return true;
}

// Precomputed allowed-move lists, indexed by previous move + 1.
const ALLOWED1 = [];
const ALLOWED2 = [];
for (let prev = -1; prev < 18; prev++) {
  ALLOWED1[prev + 1] = ALL_MOVES.filter((m) => moveAllowed(m, prev));
  ALLOWED2[prev + 1] = P2_IDX.filter((k) => moveAllowed(P2_MOVES[k], prev));
}

const p2Path = new Int32Array(24);
const p2Cp = new Int32Array(25);
const p2Ep = new Int32Array(25);
const p2Sp = new Int32Array(25);

// Depth-limited phase-2 search. Returns true when a solution of exactly
// `remaining` moves (or fewer, via the bound) is on p2Path.
function dfs2(depth, remaining, prev, budget) {
  if (budget.aborted) return false;
  if (--budget.nodes < 0) {
    budget.aborted = true;
    return false;
  }
  const cp = p2Cp[depth];
  const ep = p2Ep[depth];
  const sp = p2Sp[depth];
  const bound = Math.max(pruneCpermSperm[cp * N_SPERM + sp], pruneEpermSperm[ep * N_SPERM + sp]);
  if (bound > remaining) return false;
  if (remaining === 0) return cp === 0 && ep === 0 && sp === 0;
  for (const k of ALLOWED2[prev + 1]) {
    const m = P2_MOVES[k];
    p2Cp[depth + 1] = cpermMove[cp * 10 + k];
    p2Ep[depth + 1] = epermMove[ep * 10 + k];
    p2Sp[depth + 1] = spermMove[sp * 10 + k];
    p2Path[depth] = m;
    if (dfs2(depth + 1, remaining - 1, m, budget)) return true;
    if (budget.aborted) return false;
  }
  return false;
}

// Shortest phase-2 solution with length < limit, or null. The first move
// may not repeat the last phase-1 face (the two would merge into a
// shorter phase-1 prefix that the phase-1 search enumerates itself).
// Results are cached by phase-2 coordinates plus the forbidden first
// face: many phase-1 prefixes land on the same phase-2 state, and a
// cached optimum or proven lower bound settles them at once. The cache
// is shared across cubes and variants and only ever stores facts the
// search has proven, so it cannot change the outcome, only its cost.
const phase2Cache = new Map();

function solvePhase2(cubie, limit, lastPhase1Face, budget) {
  p2Cp[0] = cpermOf(cubie);
  p2Ep[0] = epermOf(cubie);
  p2Sp[0] = spermOf(cubie);
  const key = ((p2Cp[0] * N_EPERM + p2Ep[0]) * N_SPERM + p2Sp[0]) * 7 + (lastPhase1Face + 1);
  const hit = phase2Cache.get(key);
  if (hit !== undefined) {
    if (hit.moves !== null) return hit.moves.length < limit ? hit.moves.slice() : null;
    if (hit.lb >= limit) return null;
  }
  const lb = Math.max(
    pruneCpermSperm[p2Cp[0] * N_SPERM + p2Sp[0]],
    pruneEpermSperm[p2Ep[0] * N_SPERM + p2Sp[0]],
    hit !== undefined ? hit.lb : 0,
  );
  for (let d = lb; d < limit; d++) {
    if (dfs2First(d, lastPhase1Face, budget)) {
      const moves = Array.from(p2Path.slice(0, d));
      phase2Cache.set(key, { lb: d, moves });
      return moves.slice();
    }
    if (budget.aborted) return null;
  }
  phase2Cache.set(key, { lb: limit, moves: null });
  return null;
}

function dfs2First(limit, lastPhase1Face, budget) {
  const cp = p2Cp[0];
  const ep = p2Ep[0];
  const sp = p2Sp[0];
  if (limit === 0) return cp === 0 && ep === 0 && sp === 0;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    if (faceOf(m) === lastPhase1Face) continue;
    p2Cp[1] = cpermMove[cp * 10 + k];
    p2Ep[1] = epermMove[ep * 10 + k];
    p2Sp[1] = spermMove[sp * 10 + k];
    p2Path[0] = m;
    if (dfs2(1, limit - 1, m, budget)) return true;
    if (budget.aborted) return false;
  }
  return false;
}

const p1Path = new Int32Array(13);
const p1Tw = new Int32Array(14);
const p1Fl = new Int32Array(14);
const p1Sl = new Int32Array(14);

// One improving two-phase run on `cubie`: enumerates phase-1 prefixes of
// increasing length and keeps the shortest complete solution found before
// the node budget runs out. `best` is shared across variants.
function solveVariant(cubie, budget, best) {
  p1Tw[0] = twistOf(cubie);
  p1Fl[0] = flipOf(cubie);
  p1Sl[0] = sliceOf(cubie);
  const lb1 = Math.max(
    pruneTwistSlice[p1Tw[0] * N_SLICE + p1Sl[0]],
    pruneFlipSlice[p1Fl[0] * N_SLICE + p1Sl[0]],
  );
  for (let d1 = lb1; d1 < best.len && d1 <= 12; d1++) {
    dfs1(cubie, 0, d1, -1, budget, best);
    if (budget.aborted) return;
  }
}

function dfs1(cubie, depth, remaining, prev, budget, best) {
  if (budget.aborted) return;
  if (--budget.nodes < 0) {
    budget.aborted = true;
    return;
  }
  const tw = p1Tw[depth];
  const fl = p1Fl[depth];
  const sl = p1Sl[depth];
  const bound = Math.max(pruneTwistSlice[tw * N_SLICE + sl], pruneFlipSlice[fl * N_SLICE + sl]);
  if (bound > remaining) return;
  if (remaining === 0) {
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
      let c2 = cubie;
      for (let i = 0; i < depth; i++) c2 = applyCubieMove(c2, MOVES[p1Path[i]]);
      const lastFace = depth > 0 ? faceOf(p1Path[depth - 1]) : -1;
      const sol2 = solvePhase2(c2, best.len - depth, lastFace, budget);
      if (sol2 !== null) {
        const total = depth + sol2.length;
        if (total < best.len) {
          best.len = total;
          best.moves = Array.from(p1Path.slice(0, depth)).concat(sol2);
        }
      }
    }
    return;
  }
  for (const m of ALLOWED1[prev + 1]) {
    p1Tw[depth + 1] = twistMove[tw * 18 + m];
    p1Fl[depth + 1] = flipMove[fl * 18 + m];
    p1Sl[depth + 1] = sliceMove[sl * 18 + m];
    p1Path[depth] = m;
    dfs1(cubie, depth + 1, remaining - 1, m, budget, best);
    if (budget.aborted) return;
  }
}

// Guaranteed-terminating first-solution search, used only if the budgeted
// improving search somehow found nothing.
function solveFirst(cubie) {
  const best = { len: 31, moves: null };
  const budget = { nodes: Infinity, aborted: false };
  p1Tw[0] = twistOf(cubie);
  p1Fl[0] = flipOf(cubie);
  p1Sl[0] = sliceOf(cubie);
  const lb1 = Math.max(
    pruneTwistSlice[p1Tw[0] * N_SLICE + p1Sl[0]],
    pruneFlipSlice[p1Fl[0] * N_SLICE + p1Sl[0]],
  );
  for (let d1 = lb1; d1 <= 12 && best.moves === null; d1++) {
    dfs1First(cubie, 0, d1, -1, budget, best);
  }
  return best.moves;
}

function dfs1First(cubie, depth, remaining, prev, budget, best) {
  if (best.moves !== null) return;
  const tw = p1Tw[depth];
  const fl = p1Fl[depth];
  const sl = p1Sl[depth];
  const bound = Math.max(pruneTwistSlice[tw * N_SLICE + sl], pruneFlipSlice[fl * N_SLICE + sl]);
  if (bound > remaining) return;
  if (remaining === 0) {
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
      let c2 = cubie;
      for (let i = 0; i < depth; i++) c2 = applyCubieMove(c2, MOVES[p1Path[i]]);
      const lastFace = depth > 0 ? faceOf(p1Path[depth - 1]) : -1;
      const sol2 = solvePhase2(c2, 19, lastFace, budget);
      if (sol2 !== null) {
        best.len = depth + sol2.length;
        best.moves = Array.from(p1Path.slice(0, depth)).concat(sol2);
      }
    }
    return;
  }
  for (const m of ALLOWED1[prev + 1]) {
    p1Tw[depth + 1] = twistMove[tw * 18 + m];
    p1Fl[depth + 1] = flipMove[fl * 18 + m];
    p1Sl[depth + 1] = sliceMove[sl * 18 + m];
    p1Path[depth] = m;
    dfs1First(cubie, depth + 1, remaining - 1, m, budget, best);
    if (best.moves !== null) return;
  }
}

// ------------------------------------------------------- variants & driver

function verify(cubie, moves) {
  let c = cubie;
  for (const m of moves) c = applyCubieMove(c, MOVES[m]);
  return isSolvedCubie(c);
}

// Node budget for one cube, split across variants; unused nodes from a
// variant that finishes early carry over to the next.
const TOTAL_NODES = 45000000;
const VARIANT_SHARES = [0.30, 0.14, 0.16, 0.12, 0.16, 0.12];

function solve(cubie) {
  if (isSolvedCubie(cubie)) return [];
  const facelets = faceletsOf(cubie);
  const rotations = [
    { perm: null, faceMap: null },
    { perm: wholeCubePerm([1, 0, 0], 1), faceMap: null },
    { perm: wholeCubePerm([0, 0, 1], 1), faceMap: null },
  ];
  rotations[1].faceMap = FACE_NORMAL.map((n) => NORMAL_FACE.get(rotAbout(n, [1, 0, 0], -1).join(',')));
  rotations[2].faceMap = FACE_NORMAL.map((n) => NORMAL_FACE.get(rotAbout(n, [0, 0, 1], -1).join(',')));

  const variants = [];
  for (const rot of rotations) {
    let vc = cubie;
    if (rot.perm !== null) {
      const out = new Array(54);
      for (let i = 0; i < 54; i++) out[rot.perm[i]] = facelets[i];
      vc = cubieFromFacelets(out.join(''));
    }
    const mapFace = (moves) => (rot.faceMap === null
      ? moves
      : moves.map((m) => rot.faceMap[faceOf(m)] * 3 + (m % 3)));
    variants.push({ cubie: vc, mapBack: mapFace });
    variants.push({
      cubie: invertCubie(vc),
      mapBack: (moves) => mapFace(moves.slice().reverse().map(invertMove)),
    });
  }
  // Order: identity, its inverse, then the rotated pairs.
  const ordered = [variants[0], variants[1], variants[2], variants[3], variants[4], variants[5]];

  let bestMoves = null;
  let bestLen = 24;
  let carry = 0;
  for (let v = 0; v < ordered.length; v++) {
    if (bestLen <= 14) break;
    const cap = Math.floor(TOTAL_NODES * VARIANT_SHARES[v]) + carry;
    const budget = { nodes: cap, aborted: false };
    const best = { len: bestLen, moves: null };
    solveVariant(ordered[v].cubie, budget, best);
    carry = budget.aborted ? 0 : Math.max(0, budget.nodes);
    if (best.moves !== null) {
      const mapped = ordered[v].mapBack(best.moves);
      if (mapped.length < bestLen && verify(cubie, mapped)) {
        bestMoves = mapped;
        bestLen = mapped.length;
      }
    }
  }
  if (bestMoves === null) {
    const fallback = solveFirst(cubie);
    if (fallback !== null && verify(cubie, fallback)) bestMoves = fallback;
  }
  return bestMoves ?? [];
}

// -------------------------------------------------------------------- main

buildMoveTables();
buildPruningTables();

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort().filter((x) => /^i\d+$/.test(x))) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cubie = cubieFromFacelets(text);
  const moves = cubie === null ? [] : solve(cubie);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
