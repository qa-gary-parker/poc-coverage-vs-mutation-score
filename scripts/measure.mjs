// Runs each suite with coverage, then Stryker twice on the same suite, and writes results/.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';

const SUITES = ['runs-only', 'type-checks', 'exact-values'];
const RUNS = 2;
const repo = process.cwd();
const clean = (text) => text.replace(/\x1b\[[0-9;]*m/g, '').replaceAll(repo, '.').replaceAll(os.homedir(), '~');
const run = (cmd, args, env) => {
  const res = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', ...env } });
  return { exitCode: res.status, out: clean(res.stdout + res.stderr) };
};
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const pct = (n, d) => Math.round((10_000 * n) / d) / 100;

function mutation(report) {
  const mutants = Object.values(report.files).flatMap((f) => f.mutants);
  const count = (status) => mutants.filter((m) => m.status === status).length;
  const detected = count('Killed') + count('Timeout');
  const undetected = count('Survived') + count('NoCoverage');
  return {
    score: pct(detected, detected + undetected),
    total: mutants.length,
    killed: count('Killed'),
    timeout: count('Timeout'),
    survived: count('Survived'),
    noCoverage: count('NoCoverage'),
    survivors: mutants
      .filter((m) => m.status === 'Survived' || m.status === 'NoCoverage')
      .map((m) => ({ line: m.location.start.line, column: m.location.start.column, mutator: m.mutatorName, replacement: m.replacement }))
      .sort((a, b) => a.line - b.line || a.column - b.column || `${a.mutator}${a.replacement}`.localeCompare(`${b.mutator}${b.replacement}`)),
  };
}

rmSync('results', { recursive: true, force: true });
const summary = { runs: RUNS, suites: {} };

for (const suite of SUITES) {
  const out = join('results', suite);
  mkdirSync(out, { recursive: true });
  rmSync('coverage', { recursive: true, force: true });

  const test = run('npx', ['vitest', 'run', '--coverage'], { SUITE: suite });
  writeFileSync(join(out, 'test.txt'), test.out);
  if (test.exitCode !== 0) throw new Error(`${suite}: the suite failed, see ${out}/test.txt`);
  writeFileSync(join(out, 'coverage-summary.json'), clean(readFileSync('coverage/coverage-summary.json', 'utf8')));
  const total = readJson('coverage/coverage-summary.json').total;
  const coverage = Object.fromEntries(['lines', 'statements', 'branches', 'functions'].map((k) => [k, total[k].pct]));
  const tests = Number(test.out.match(/Tests\s+(\d+) passed/)?.[1]);

  const scores = [];
  for (let i = 1; i <= RUNS; i++) {
    rmSync(join('reports', suite), { recursive: true, force: true });
    const stryker = run('npx', ['stryker', 'run'], { SUITE: suite });
    writeFileSync(join(out, `stryker-${i}.txt`), stryker.out);
    if (stryker.exitCode !== 0) throw new Error(`${suite}: Stryker failed, see ${out}/stryker-${i}.txt`);
    scores.push(mutation(readJson(join('reports', suite, 'mutation.json'))));
  }
  if (scores.some((s) => JSON.stringify(s) !== JSON.stringify(scores[0]))) throw new Error(`${suite}: the ${RUNS} Stryker runs differ`);

  const report = readJson(join('reports', suite, 'mutation.json'));
  report.projectRoot = '.';
  writeFileSync(join(out, 'mutation.json'), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(out, 'mutation.html'), clean(readFileSync(join('reports', suite, 'mutation.html'), 'utf8')));
  summary.suites[suite] = { tests, coverage, mutation: scores[0] };
}

writeFileSync('results/summary.json', `${JSON.stringify(summary, null, 2)}\n`);

const rows = SUITES.map((s) => {
  const { tests, coverage: c, mutation: m } = summary.suites[s];
  return `| ${s} | ${tests} | ${c.lines}% | ${c.branches}% | ${m.score}% | ${m.killed + m.timeout} / ${m.total} | ${m.survived + m.noCoverage} |`;
});
const survivors = SUITES.filter((s) => summary.suites[s].mutation.survivors.length).map((s) => [
  `## ${s}: surviving mutants`,
  '',
  ...summary.suites[s].mutation.survivors.map((m) => `- line ${m.line}:${m.column}, ${m.mutator}: \`${m.replacement}\``),
  '',
].join('\n'));
writeFileSync('results/summary.md', [
  '# Coverage vs mutation score',
  '',
  `Each suite runs against \`src/retry.ts\`. Stryker ran ${RUNS} times per suite with the same result.`,
  '',
  '| Suite | Tests | Line coverage | Branch coverage | Mutation score | Mutants detected | Mutants survived |',
  '|---|---|---|---|---|---|---|',
  ...rows,
  '',
  ...survivors,
].join('\n'));

const pkg = (name) => readJson(join('node_modules', name, 'package.json')).version;
writeFileSync('results/env.json', `${JSON.stringify({
  node: process.version,
  os: `${os.type()} ${os.release()} ${os.arch()}`,
  vitest: pkg('vitest'),
  '@vitest/coverage-v8': pkg('@vitest/coverage-v8'),
  '@stryker-mutator/core': pkg('@stryker-mutator/core'),
  '@stryker-mutator/vitest-runner': pkg('@stryker-mutator/vitest-runner'),
}, null, 2)}\n`);

for (const s of SUITES) console.log(`${s}: ${summary.suites[s].coverage.lines}% lines, ${summary.suites[s].mutation.score}% mutation score`);
