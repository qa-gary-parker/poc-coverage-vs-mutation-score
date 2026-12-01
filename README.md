# poc-coverage-vs-mutation-score

Chapter 1 of [Mutation Testing for the AI Era](https://garyparker.dev/mutation-testing). Write-up: [Coverage tells you code ran, not that it was checked](https://garyparker.dev/blog/coverage-vs-mutation-score).

**The question:** if a suite has 100% line and branch coverage, does it check the code?

**The answer:** not always. Three suites run against the same module. All three reach 100% line and branch coverage. Their mutation scores are 18.42%, 34.21% and 100%.

## Results

The module: [`src/retry.ts`](src/retry.ts). `shouldRetry(status)` says if an HTTP status is worth another try. `retryDelay(attempt)` gives an exponential backoff delay with a cap, and throws on an attempt out of range. 38 mutants.

| Suite | What the tests check | Tests | Line coverage | Branch coverage | Mutation score | Mutants survived |
|---|---|---|---|---|---|---|
| [`runs-only`](tests/runs-only/retry.test.ts) | that each call returns something (`toBeDefined()`); the out-of-range call sits in a `try`/`catch` | 4 | 100% | 100% | 18.42% | 31 of 38 |
| [`type-checks`](tests/type-checks/retry.test.ts) | the type of each result, a delay above 0, and that bad input throws | 3 | 100% | 100% | 34.21% | 25 of 38 |
| [`exact-values`](tests/exact-values/retry.test.ts) | the exact result at each boundary, and the error message | 17 | 100% | 100% | 100% | 0 of 38 |

- `shouldRetry` has 22 mutants. 21 survive in `runs-only` and in `type-checks`. The only one killed empties the function body, so it returns `undefined`.
- `retryDelay` has 15 mutants. 9 survive in `runs-only`. The 6 it kills make a call throw, or return `undefined`: a crash fails a test even when the test checks nothing.
- `type-checks` kills 11 of the 15 `retryDelay` mutants. The 4 that survive: the error message emptied, `Math.min` changed to `Math.max`, `*` changed to `/`, and `attempt - 1` changed to `attempt + 1`. `toThrow()` with no message passes on an empty message, and the other 3 still return a delay above 0.
- Every surviving mutant, by line: [`results/summary.md`](results/summary.md). The Stryker HTML report for each suite: `results/<suite>/mutation.html`.

Limits: one small module and hand-written suites. A real suite is rarely this pure; the point is that coverage gives the same number for all three.

## Run it again

```bash
npm ci
npm test            # all 3 suites
npm run measure     # rewrites results/
SUITE=type-checks npx vitest run --coverage
SUITE=type-checks npx stryker run
```

## Files

- `src/retry.ts`: the module.
- `tests/<suite>/retry.test.ts`: the 3 suites. `SUITE=<suite>` picks one ([`vitest.config.ts`](vitest.config.ts), [`stryker.config.mjs`](stryker.config.mjs)).
- `scripts/measure.mjs`: runs each suite with coverage, runs Stryker twice per suite, fails if the 2 runs differ, and writes `results/`.
- `results/summary.json` and `results/summary.md`: the numbers above. `results/<suite>/`: `coverage-summary.json`, `mutation.json`, `mutation.html`, `test.txt`, `stryker-1.txt`, `stryker-2.txt`. `results/env.json`: tool versions.
- [`.github/workflows/measure.yml`](.github/workflows/measure.yml): runs the measure on every push and fails if `results/summary.json` changes.

## Method

- Tools: Vitest 5.1.2 with `@vitest/coverage-v8` 5.1.2, StrykerJS 10.1.1 with the Vitest runner, Node v24.14.1, macOS (Darwin 24.6.0, arm64), as recorded in `results/env.json`.
- Stryker uses its default mutators and `perTest` coverage analysis. Mutation score = (killed + timeout) / (killed + timeout + survived + no coverage).
- Each suite ran under Stryker twice with the same status for every mutant.

<!-- links:start -->
## Links

- Write-up: [100% Coverage, 18% Mutation Score: What Coverage Doesn't Check](https://garyparker.dev/blog/coverage-vs-mutation-score)
- Video: [youtu.be/SkxF6BPdc2Y](https://youtu.be/SkxF6BPdc2Y)
- More experiments: [garyparker.dev/measured](https://garyparker.dev/measured)
- Newsletter: [garyparker.dev/newsletter](https://garyparker.dev/newsletter)
<!-- links:end -->
