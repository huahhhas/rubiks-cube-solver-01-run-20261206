// Rubik's Cube solver — my own two-phase search, written from scratch in this session.
// A scrambled cube (54 facelets, Kociemba order U,R,F,D,L,B) is parsed into
// cubie coordinates, then solved with Herbert Kociemba's two-phase algorithm,
// reimplemented here: phase 1 drives corner twist, edge flip and the slice
// edges to zero (the G1 subgroup); phase 2 permutes inside G1. Move and
// pruning tables are built at run time by BFS, so the repository ships no
// lookup data. The search is budgeted by a deterministic node count (never
// the wall clock), so two runs agree byte for byte. Node 22, stdlib only.
//
// Coordinates (all standard Kociemba): twist 0..2186, flip 0..2047,
// FRtoBR 0..11879 (= slice*24 + slice permutation), URFtoDLF 0..20159,
// URtoDF 0..20159, URtoUL / UBtoDF 0..1319 (under 336 inside G1).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// The six quarter turns as cubie permutations / orientation deltas.
// Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB; edges UR,UF,UL,UB,DR,DF,DL,DB,
// FR,FL,BL,BR. Applying a turn: new[i] = old[perm[i]], orientation added.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet indices (face*9 + row-major 0..8) of each corner / edge slot.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

// One quarter turn of face f on a cubie state (this * BASIC[f]).
function turnFace(c: Cubie, f: number): void {
  const mv = BASIC[f];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[mv.cp[i]]; co[i] = (c.co[mv.cp[i]] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[mv.ep[i]]; eo[i] = (c.eo[mv.ep[i]] + mv.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// Move m (face*3 + power, power 0 quarter, 1 half, 2 counter-quarter).
function applyMove(c: Cubie, m: number): void {
  const f = (m / 3) | 0;
  for (let k = 0; k <= m % 3; k++) turnFace(c, f);
}

// Parse a 54-letter facelet string into cubie form, or null when invalid.
function parseFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>(), seenE = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const j = CORNER_COLOR.findIndex((cc) =>
      cc[0] === s[fl[ori]] && cc[1] === s[fl[(ori + 1) % 3]] && cc[2] === s[fl[(ori + 2) % 3]]);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]], b = s[fl[1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------- coordinates

function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}
const fact = (n: number): number => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
function rotL(a: number[], l: number, r: number): void {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
}
function rotR(a: number[], l: number, r: number): void {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
}

// Kociemba's permutation index for the pieces lo..hi of an array (corners
// n=8, edges n=12). fromEnd scans the positions from the far end (FRtoBR).
// Returns a*(k+1)! + b: a the combination rank of the pieces' positions,
// b the permutation rank of their order.
function permGet(arr: number[], lo: number, hi: number, fromEnd: boolean): number {
  const n = arr.length, k = hi - lo, maxB = fact(k + 1);
  const our = new Array(k + 1).fill(-1);
  let a = 0, b = 0, x = 0;
  if (fromEnd) {
    for (let j = n - 1; j >= 0; j--) {
      if (lo <= arr[j] && arr[j] <= hi) { a += cnk(n - 1 - j, x + 1); our[k - x] = arr[j]; x++; }
    }
  } else {
    for (let j = 0; j < n; j++) {
      if (lo <= arr[j] && arr[j] <= hi) { a += cnk(j, x + 1); our[x] = arr[j]; x++; }
    }
  }
  for (let j = k; j >= 0; j--) {
    let t = 0;
    while (our[j] !== lo + j) { rotL(our, 0, j); t++; }
    b = (j + 1) * b + t;
  }
  return a * maxB + b;
}

// Inverse of permGet: fills arr with -1, then places pieces lo..hi per idx.
function permSet(arr: number[], lo: number, hi: number, fromEnd: boolean, idx: number): void {
  const n = arr.length, k = hi - lo, maxB = fact(k + 1);
  const our: number[] = [];
  for (let i = 0; i <= k; i++) our.push(lo + i);
  let b = idx % maxB, a = (idx / maxB) | 0;
  for (let i = 0; i < n; i++) arr[i] = -1;
  for (let j = 1; j <= k; j++) {
    let t = b % (j + 1);
    b = (b / (j + 1)) | 0;
    while (t-- > 0) rotR(our, 0, j);
  }
  let x = k;
  if (fromEnd) {
    for (let j = 0; j < n; j++) {
      const c = cnk(n - 1 - j, x + 1);
      if (a - c >= 0) { arr[j] = our[k - x]; a -= c; x--; }
    }
  } else {
    for (let j = n - 1; j >= 0; j--) {
      const c = cnk(j, x + 1);
      if (a - c >= 0) { arr[j] = our[x]; a -= c; x--; }
    }
  }
}

const getTwist = (co: number[]): number => {
  let v = 0;
  for (let i = 0; i <= 6; i++) v = 3 * v + co[i];
  return v;
};
function setTwist(co: number[], v: number): void {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { co[i] = v % 3; v = (v / 3) | 0; parity += co[i]; }
  co[7] = (3 - (parity % 3)) % 3;
}
const getFlip = (eo: number[]): number => {
  let v = 0;
  for (let i = 0; i <= 10; i++) v = 2 * v + eo[i];
  return v;
};
function setFlip(eo: number[], v: number): void {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = v % 2; v = (v / 2) | 0; parity += eo[i]; }
  eo[11] = (2 - (parity % 2)) % 2;
}

const cornerParity = (c: Cubie): number => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables

const N_TWIST = 2187, N_FLIP = 2048, N_FR = 11880, N_SLICE = 495, N_SP = 24;
const N_CP = 20160, N_EP = 20160, N_UL = 1320;

type Tables = {
  twist: Int32Array; flip: Int32Array; fr: Int32Array;
  cp: Int32Array; ep: Int32Array; ul: Int32Array; df: Int32Array;
  merge: Int32Array;
  sliceTwist: Uint8Array; sliceFlip: Uint8Array;
  sliceCpPar: Uint8Array; sliceEpPar: Uint8Array;
};

function buildTables(): Tables {
  // One move table per coordinate: decode i, apply each of the 18 moves,
  // encode back. The untouched half of the cube stays solved, so only the
  // tabulated coordinate changes.
  function moveTable(size: number, set: (c: Cubie, i: number) => void, get: (c: Cubie) => number): Int32Array {
    const tab = new Int32Array(size * 18);
    for (let i = 0; i < size; i++) {
      const fresh = solvedCubie();
      set(fresh, i);
      for (let f = 0; f < 6; f++) {
        for (let p = 0; p < 3; p++) { turnFace(fresh, f); tab[i * 18 + f * 3 + p] = get(fresh); }
        turnFace(fresh, f);
      }
    }
    return tab;
  }
  const twist = moveTable(N_TWIST, (c, i) => setTwist(c.co, i), (c) => getTwist(c.co));
  const flip = moveTable(N_FLIP, (c, i) => setFlip(c.eo, i), (c) => getFlip(c.eo));
  const fr = moveTable(N_FR, (c, i) => permSet(c.ep, 8, 11, true, i), (c) => permGet(c.ep, 8, 11, true));
  const cp = moveTable(N_CP, (c, i) => permSet(c.cp, 0, 5, false, i), (c) => permGet(c.cp, 0, 5, false));
  const ep = moveTable(N_EP, (c, i) => permSet(c.ep, 0, 5, false, i), (c) => permGet(c.ep, 0, 5, false));
  const ul = moveTable(N_UL, (c, i) => permSet(c.ep, 0, 2, false, i), (c) => permGet(c.ep, 0, 2, false));
  const df = moveTable(N_UL, (c, i) => permSet(c.ep, 3, 5, false, i), (c) => permGet(c.ep, 3, 5, false));

  // Merge URtoUL x UBtoDF -> URtoDF (both live in the 8 U/D slots inside G1,
  // so their indices stay under 336 there).
  const merge = new Int32Array(336 * 336).fill(-1);
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      const a = solvedCubie(), b = solvedCubie();
      permSet(a.ep, 0, 2, false, x);
      permSet(b.ep, 3, 5, false, y);
      let ok = true;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { ok = false; break; }
          b.ep[i] = a.ep[i];
        }
      }
      if (ok) merge[x * 336 + y] = permGet(b.ep, 0, 5, false);
    }
  }

  // BFS distance tables. next(i, m) is the neighbour of state i under move m.
  function bfs(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
    const dist = new Uint8Array(size).fill(255);
    const q = new Int32Array(size);
    dist[0] = 0; q[0] = 0;
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++], d = dist[s] + 1;
      for (const m of moves) {
        const t = next(s, m);
        if (dist[t] === 255) { dist[t] = d; q[tail++] = t; }
      }
    }
    return dist;
  }
  const ALL18 = Array.from({ length: 18 }, (_, m) => m);
  // Phase 2 moves: U,U2,U',R2,F2,D,D2,D',L2,B2.
  const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
  // A quarter turn flips corner parity, a half turn keeps it.
  const parAfter = (p: number, m: number): number => p ^ (m % 3 === 1 ? 0 : 1);

  // Phase 1: (twist, slice) and (flip, slice), index coord*495 + slice.
  const sliceOf = (frCoord: number): number => (frCoord / N_SP) | 0;
  const sliceTwist = bfs(N_TWIST * N_SLICE, ALL18, (i, m) => {
    const slice = i % N_SLICE, tw = (i / N_SLICE) | 0;
    return twist[tw * 18 + m] * N_SLICE + sliceOf(fr[slice * N_SP * 18 + m]);
  });
  const sliceFlip = bfs(N_FLIP * N_SLICE, ALL18, (i, m) => {
    const slice = i % N_SLICE, fl = (i / N_SLICE) | 0;
    return flip[fl * 18 + m] * N_SLICE + sliceOf(fr[slice * N_SP * 18 + m]);
  });
  // Phase 2: (corner perm, slice perm, parity) and (edge perm, slice perm,
  // parity), index (perm*24 + slicePerm)*2 + parity.
  const sliceCpPar = bfs(N_CP * N_SP * 2, MOVES2, (i, m) => {
    const par = i % 2, sp = ((i / 2) | 0) % N_SP, c = ((i / 2 / N_SP) | 0);
    return (cp[c * 18 + m] * N_SP + (fr[sp * 18 + m] % N_SP)) * 2 + parAfter(par, m);
  });
  const sliceEpPar = bfs(N_EP * N_SP * 2, MOVES2, (i, m) => {
    const par = i % 2, sp = ((i / 2) | 0) % N_SP, e = ((i / 2 / N_SP) | 0);
    return (ep[e * 18 + m] * N_SP + (fr[sp * 18 + m] % N_SP)) * 2 + parAfter(par, m);
  });
  return { twist, flip, fr, cp, ep, ul, df, merge, sliceTwist, sliceFlip, sliceCpPar, sliceEpPar };
}

// ---------------------------------------------------------------- search

// Moves allowed after a move of face `last` (6 = none yet): no face twice
// running, and of an opposite pair only the earlier face (U before D,
// R before L, F before B) may come second.
function allowedAfter(moves: number[], last: number): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
  }
  return out;
}
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const NEXT1: number[][] = Array.from({ length: 7 }, (_, last) =>
  allowedAfter(Array.from({ length: 18 }, (_, m) => m), last));
const NEXT2: number[][] = Array.from({ length: 7 }, (_, last) => allowedAfter(MOVES2, last));
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
const MOVE_NAME = Array.from({ length: 18 }, (_, m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3]);

// Search state, reset per cube.
let T: Tables;
let spent = 0, budget = 0, stopped = false;
let best: number[] | null = null, bestLen = 23;
const path = new Int8Array(32);

function solveCube(cube: Cubie, nodeBudget: number, firstOnly = false): number[] | null {
  const flip0 = getFlip(cube.eo), twist0 = getTwist(cube.co);
  const fr0 = permGet(cube.ep, 8, 11, true), slice0 = (fr0 / N_SP) | 0;
  const cp0 = permGet(cube.cp, 0, 5, false);
  const ul0 = permGet(cube.ep, 0, 2, false), df0 = permGet(cube.ep, 3, 5, false);
  const par0 = cornerParity(cube);

  spent = 0; budget = nodeBudget; stopped = false;
  best = null; bestLen = 23;

  const dist1 = (fl: number, tw: number, sl: number): number =>
    Math.max(T.sliceFlip[fl * N_SLICE + sl], T.sliceTwist[tw * N_SLICE + sl]);
  const dist2 = (e: number, c: number, sp: number, par: number): number =>
    Math.max(T.sliceEpPar[(e * N_SP + sp) * 2 + par], T.sliceCpPar[(c * N_SP + sp) * 2 + par]);
  const parAfter = (p: number, m: number): number => p ^ (m % 3 === 1 ? 0 : 1);

  function phase2(d: number, togo: number, e: number, c: number, sp: number, par: number, last: number): boolean {
    if (++spent > budget) { stopped = true; return false; }
    if (togo === 0) return dist2(e, c, sp, par) === 0;
    if (dist2(e, c, sp, par) > togo) return false;
    for (const m of NEXT2[last]) {
      path[d] = m;
      if (phase2(d + 1, togo - 1, T.ep[e * 18 + m], T.cp[c * 18 + m], T.fr[sp * 18 + m] % N_SP, parAfter(par, m), (m / 3) | 0)) return true;
      if (stopped) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let c = cp0, frc = fr0, par = par0, u = ul0, d = df0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      c = T.cp[c * 18 + m]; frc = T.fr[frc * 18 + m]; par = parAfter(par, m);
      u = T.ul[u * 18 + m]; d = T.df[d * 18 + m];
    }
    const e = T.merge[u * 336 + d];
    if (e < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const sp = frc % N_SP;
    const d2min = dist2(e, c, sp, par);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, e, c, sp, par, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        // With firstOnly the first solution found ends the search at once
        // (the fallback path: a guaranteed answer, never a long hunt).
        if (firstOnly) stopped = true;
        return;
      }
      if (stopped) return;
    }
  }

  function phase1(d: number, togo: number, fl: number, tw: number, sl: number, last: number): void {
    if (++spent > budget) { stopped = true; return; }
    if (togo === 0) {
      if (dist1(fl, tw, sl) === 0 && (d === 0 || !IN_MOVES2[path[d - 1]])) startPhase2(d);
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    for (const m of NEXT1[last]) {
      path[d] = m;
      phase1(d + 1, togo - 1, T.flip[fl * 18 + m], T.twist[tw * 18 + m], (T.fr[sl * N_SP * 18 + m] / N_SP) | 0, (m / 3) | 0);
      if (stopped) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stopped; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return best;
}

// Nodes spent on one cube. 12M nodes run in ~0.5 s here; ten cubes stay
// far inside the 60 s wall for the whole set.
const NODES_PER_CUBE = 12_000_000;

// ---------------------------------------------------------------- driver

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
T = buildTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = parseFacelets(facelets);
  // Budgeted search for a short solution; if it somehow spends the whole
  // budget before any solution (a harder cube than any in practice), fall
  // back to an unbounded first-solution search so the instance is still
  // answered. Both searches count nodes, never the clock.
  let moves: number[] = [];
  if (cube !== null) {
    moves = solveCube(cube, NODES_PER_CUBE) ?? solveCube(cube, Infinity, true) ?? [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}
