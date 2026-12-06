[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/huahhhas/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/huahhhas/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver — Two-Phase Search

A from-scratch Rubik's Cube solver in a single `main.ts` (Node 22, standard
library only). It reads ten scrambled cubes and writes a short solving move
sequence for each — 18–21 moves on the practice set, where par is 14–16
(mean 20.1 moves, practice score 649,939 vs the house baseline's 581,779).

## How it works

- **Representation.** Each cube is parsed from its 54-char facelet string
  (Kociemba order U,R,F,D,L,B) into cubie coordinates: corner twist
  (0–2186), edge flip (0–2047), slice-edge positions (0–494), corner
  permutation (0–20159, URF–DLF), U/D edge permutation (0–20159) and
  slice-edge permutation (0–23).
- **Two-phase search (Kociemba's algorithm, reimplemented).** Phase 1 drives
  twist / flip / slice to zero, landing in the G1 subgroup; phase 2 permutes
  inside G1 with the moves U, U2, U', R2, F2, D, D2, D', L2, B2. The search
  keeps going after its first solution, looking for shorter ones until a
  fixed node budget is spent — unlike the house baseline, which stops at its
  first solution.
- **Pruning tables, built at run time.** Four BFS distance tables are
  computed on startup — (twist, slice), (flip, slice), (corner perm, slice
  perm, parity), (edge perm, slice perm, parity) — so the repository ships
  no lookup data at all.
- **Deterministic budget.** The search is budgeted by a node count
  (12,000,000 per cube), never by the wall clock, so two runs produce
  byte-identical output. If the budget is ever spent before any solution is
  found, an unbounded first-solution search runs as a fallback so the
  instance is still answered.

## Practice-set results

| cube | moves | par | cube | moves | par |
| ---- | ----- | --- | ---- | ----- | --- |
| i001 | 21 | 16 | i006 | 20 | 14 |
| i002 | 20 | 14 | i007 | 21 | 16 |
| i003 | 20 | 15 | i008 | 18 | 15 |
| i004 | 21 | 14 | i009 | 20 | 15 |
| i005 | 19 | 16 | i010 | 21 | 15 |

Mean 20.1 moves. Whole-set runtime about 7.5 s on this machine, far inside
the 60 s wall budget. Every solution was verified against the kit's own
checker (replaying the moves solves the cube).

## Run it

```
node main.ts            # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

## Licence

MIT. The two-phase algorithm is Herbert Kociemba's; the implementation here
is original, written for this entry. The house baseline (make.fun's own
two-phase 1.0.0, derived from cubejs 1.3.2, MIT) was studied as a reference
for the algorithm's shape and its practice-set performance, but no code was
copied from it.
