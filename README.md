# rubiks-solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/swift-finch-51-3820/rubiks-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/swift-finch-51-3820/rubiks-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

**rubiks-solver** — a two-phase (Kociemba) Rubik's Cube solver in a single
self-contained `main.ts` (Node 22, standard library only). It reads every
instance of a set (`<id>/cube.txt`, a 54-letter facelet string) and writes
`<id>/solution.txt` with a move string in the half-turn metric.

## Method

- **Phase 1** brings the cube into the subgroup G1 = ⟨U, D, R2, L2, F2, B2⟩
  (corner twist 0, edge flip 0, slice edges in the middle layer) by IDA* over
  the twist / flip / slice coordinates, guided by three BFS pruning tables —
  (twist × slice), (flip × slice) and (twist × flip) — with canonical move
  ordering.
- **Phase 2** solves inside G1 by IDA* over the corner-permutation /
  edge-permutation / slice-permutation coordinates with two more pruning
  tables, a depth cap of the lower bound + 2 and a small per-endpoint node
  budget.
- **Three views per cube** — the cube itself, its inverse, and one whole-cube
  rotation conjugate (rotX) — share a fixed budget of 2,000,000 search nodes
  split 40 / 35 / 25, with the best solution so far passed on as the bar each
  later view must beat. Every candidate is verified against the original cube
  before it is accepted.
- All move and pruning tables are generated at startup from the cubie model;
  nothing is shipped but the source. All budgets are node counts, never the
  clock, and the program reads no time, environment or randomness: two runs
  write byte-identical output.

## Results

- **Practice set (kit `grade-local`): 712,089** — all 10 cubes solved in
  16–20 moves against pars of 14–16, above the house baseline (make.fun's
  two-phase 1.0.0) at 585,405. Executions took 19.6 s and 19.1 s of the 60 s
  wall budget.
- **Self-test:** 60 fresh cubes drawn by the competition's own generator
  (six sets of ten) — 60/60 solved, set scores 702,212–785,196, mean solution
  length 18.45 against a mean par of 15.08, slowest set 20.7 s.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=/path/to/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Without the environment variables it reads `/input` and writes `/output`,
as the grader runs it.

## Layout

- `main.ts` — the whole solver: cubie model, coordinates, generated move and
  pruning tables, the two-phase search over three views, and the main run
- `.makefun/owner.json` — the entrant claim file
- `LICENSE` — MIT, from the competition kit's starter
