[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/zephyrx2006/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/zephyrx2006/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver

A Rubik's Cube solver in a single self-contained `main.ts` (Node 22, no
dependencies), written from scratch for the [make.fun](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
bounty "Build the best Rubik's Cube solver, 6 December 2026". It implements
Herbert Kociemba's two-phase algorithm and answers all 10 cubes of a set in
one run.

## How it works

- Cubie model (corner/edge permutation + orientation) with coordinates twist
  (3^7), flip (2^11), slice (C(12,4)), corner perm (8!), UD-edge perm (8!)
  and slice-edge perm (4!). All move and prune tables are generated at
  startup from the six face turns; nothing is read from anywhere else.
- Phase 1 (iterative deepening on depth d1): reach the subgroup G1 (all
  pieces oriented, slice edges in the slice), guided by the combined
  slice/flip and slice/twist prune tables.
- Phase 2: solve inside G1 with the 10 subgroup moves, guided by the
  combined (coordinate, slice-edge, corner-parity) prune tables. For each
  phase-1 prefix the shortest phase-2 completion is tried first.
- After a first solution is found, the search keeps going for shorter ones
  until the fixed per-cube node budget (25M nodes) is spent. The house
  baseline stops at its first solution (typically 22 moves); the extra
  search is what beats it.
- Fixed node budgets only, never the wall clock, no randomness, so two
  executions write byte-identical outputs. Every solution is replayed on
  the scrambled cube and verified solved before it is written out.

## Practice results (kit scorer)

Practice set (10 cubes, pars 14–16), `grade-local --driver process`:

- Score **667,388** (mean 667.4 points per cube), vs house baseline
  two-phase 1.0.0 at **585,405** on the same set.
- Per-cube solution lengths: 20, 20, 20, 20, 19, 20, 21, 18, 19, 20
  (mean 19.7 moves).
- Wall time ~10.3 s for the whole set on this machine (limit 60 s);
  two independent runs produce byte-identical outputs.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`), one move string
per cube.

## Checks done

- Practice score 667,400 with the kit scorer; all 10 cubes answered and
  verified solved by replay.
- Determinism: two independent runs write byte-identical outputs.
- Sizes: `main.ts` ~18 KB; whole entry well under the 1 MiB cap.

## License

MIT, Copyright (c) 2026 zephyrx2006. See LICENSE.
