// Records the walkthrough from results/ on stage.html, timed to the narration.
import { test, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = path.join(here, 'out');
const SPEED = process.env.SPEED ?? '1.15';
const VOICE = process.env.VOICE ?? '';
// Narration clips: NARRATE renders one line (`NARRATE [-v VOICE] -s SPEED -o out.wav "line"`), NARRATE_CHECK checks them all.
// The hash of NARRATE_KEY_FILE joins the clip cache key, so a change to that file renders every line again.
const NARRATE = process.env.NARRATE ?? '';
const NARRATE_CHECK = process.env.NARRATE_CHECK ?? '';
const keyFile = process.env.NARRATE_KEY_FILE ?? '';
const VOICE_KEY = VOICE && keyFile && fs.existsSync(keyFile) ? `${VOICE}:${crypto.createHash('sha1').update(fs.readFileSync(keyFile)).digest('hex').slice(0, 8)}` : VOICE;
// HQ=1: 2x-DPR CDP screencast instead of recordVideo, voice chain, -14 LUFS, variable pauses, room tone
const HQ = !!process.env.HQ;
const GAP = 550;
const GAP_IN = 380; // HQ: pause within a chapter
const GAP_OUT = 1000; // HQ: pause before a new chapter
// A step whose actions outlast its narration still shows its final state this long before the next step
const HOLD = 1200;
// FAST=1: no narration, one screenshot per step in out/frames, no video
const FAST = !!process.env.FAST;
// PLAN=1: render the narration, write the predicted out/narration.tsv and out/chapters.txt, no recording
const PLAN = !!process.env.PLAN;

const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p), 'utf8');
const json = (...p: string[]) => JSON.parse(read('results', ...p));
type Suite = 'runs-only' | 'type-checks' | 'exact-values';
const SUITES: Suite[] = ['runs-only', 'type-checks', 'exact-values'];
type Pos = { line: number; column: number };
type Mutant = { id: string; mutatorName: string; replacement: string; status: string; statusReason?: string; killedBy?: string[]; location: { start: Pos; end: Pos } };
type Cov = Record<'lines' | 'statements' | 'branches' | 'functions', { total: number; covered: number; pct: number }>;
const SUM = json('summary.json') as { runs: number; suites: Record<Suite, { tests: number; coverage: Record<string, number>; mutation: { score: number; total: number; killed: number; survived: number } }> };
const ENV = json('env.json');
const REPORT = Object.fromEntries(SUITES.map((s) => [s, json(s, 'mutation.json')]));
const COV = Object.fromEntries(SUITES.map((s) => [s, json(s, 'coverage-summary.json').total as Cov])) as Record<Suite, Cov>;
const TEST_TXT = Object.fromEntries(SUITES.map((s) => [s, read('results', s, 'test.txt')])) as Record<Suite, string>;
const STRYKER = (s: Suite, i: number) => read('results', s, `stryker-${i}.txt`);
const byLoc = (a: Mutant, b: Mutant) => a.location.start.line - b.location.start.line || a.location.start.column - b.location.start.column || Number(a.id) - Number(b.id);
const MUTANTS = Object.fromEntries(SUITES.map((s) => [s, (Object.values(REPORT[s].files)[0] as { mutants: Mutant[] }).mutants.sort(byLoc)])) as Record<Suite, Mutant[]>;
const TESTS = Object.fromEntries(SUITES.map((s) => [s, Object.fromEntries(Object.values(REPORT[s].testFiles as Record<string, { tests: { id: string; name: string }[] }>).flatMap((f) => f.tests.map((t) => [t.id, t.name])))])) as Record<Suite, Record<string, string>>;
const ALL = MUTANTS['runs-only'];
const SRC = read('src', 'retry.ts');
const TEST_SRC = Object.fromEntries(SUITES.map((s) => [s, read('tests', s, 'retry.test.ts')])) as Record<Suite, string>;
const CONFIG = read('stryker.config.mjs');
const WORKFLOW = read('.github', 'workflows', 'measure.yml');
const MEASURE = read('scripts', 'measure.mjs');

// The module with one mutant applied, loaded so the narration can quote what the mutant returns
const srcLines = SRC.split('\n');
const offset = (p: Pos) => srcLines.slice(0, p.line - 1).reduce((a, l) => a + l.length + 1, 0) + p.column - 1;
const original = (m: Mutant) => SRC.slice(offset(m.location.start), offset(m.location.end));
type Mod = { DEFAULTS: { baseMs: number; maxMs: number; maxAttempts: number }; shouldRetry: (s: number) => boolean; retryDelay: (a: number, o?: unknown) => number };
const load = (src: string): Mod => new Function(`${stripTypeScriptTypes(src).replace(/export /g, '')}\nreturn { DEFAULTS, shouldRetry, retryDelay };`)();
const REAL = load(SRC);
const mutated = (m: Mutant) => load(SRC.slice(0, offset(m.location.start)) + m.replacement + SRC.slice(offset(m.location.end)));
const fnOf = (m: Mutant) => (m.location.start.line < 10 ? 'DEFAULTS' : m.location.start.line < 16 ? 'shouldRetry' : 'retryDelay');
const M = (at: string, replacement: string) => {
  const found = ALL.filter((m) => `${m.location.start.line}:${m.location.start.column}` === at && m.replacement.startsWith(replacement));
  if (found.length !== 1) throw new Error(`${found.length} mutants at ${at} starting ${replacement}`);
  return found[0];
};
const statusIn = (s: Suite, m: Mutant) => MUTANTS[s].find((x) => x.id === m.id)!;
const killer = (s: Suite, m: Mutant) => TESTS[s][statusIn(s, m).killedBy![0]];
const inFn = (s: Suite, fn: string, status?: string) => MUTANTS[s].filter((m) => fnOf(m) === fn && (!status || m.status === status));
// The source lines a mutant changes, before and after
const diff = (m: Mutant) => {
  const { start, end } = m.location;
  const first = srcLines[start.line - 1];
  const indent = first.length - first.trimStart().length;
  const before = srcLines.slice(start.line - 1, end.line).map((l) => `- ${l.slice(indent)}`).join('\n');
  return [before, `+ ${(first.slice(0, start.column - 1) + m.replacement + srcLines[end.line - 1].slice(end.column - 1)).slice(indent)}`];
};
const LABEL = (m: Mutant) => (m.replacement === '{}' ? 'body emptied' : m.replacement === '``' ? 'message emptied' : m.replacement.startsWith('Math.max') ? 'Math.max' : m.replacement.startsWith('options.baseMs /') ? 'baseMs / 2 **' : m.replacement);

const TRUE = M('11:7', 'true');
const EQ501 = M('12:43', 'status === 501');
const GT500 = M('12:10', 'status > 500');
const SR_BODY = M('10:54', '{}');
const RD_BODY = M('16:87', '{}');
const LE1 = M('17:7', 'attempt <= 1');
const NO_THROW = M('17:53', '{}');
const DEF = M('7:39', '{}');
const MAX = M('20:10', 'Math.max');
const DIV = M('20:19', 'options.baseMs /');
const PLUS = M('20:42', 'attempt + 1');
const MSG = M('18:26', '``');
const TC_SURVIVORS = [MAX, DIV, PLUS, MSG];

const ATTEMPTS = [1, 2, 3, 4, 5];
const delays = (mod: Mod) => ATTEMPTS.map((a) => mod.retryDelay(a));
const fmtMs = (n: number) => String(Math.round(n * 100) / 100);
const ro = SUM.suites['runs-only'];
const tc = SUM.suites['type-checks'];
const ev = SUM.suites['exact-values'];
const roKilledRd = inFn('runs-only', 'retryDelay', 'Killed');
const throwsOnValid = roKilledRd.filter((m) => m.statusReason?.startsWith('attempt must be between'));
const returnsUndefined = roKilledRd.filter((m) => m.statusReason?.startsWith('expected undefined to be defined'));
const strykerScores = (s: Suite) => [1, 2].map((i) => /All files \|\s+([\d.]+)/.exec(STRYKER(s, i))![1]);
const statusList = (s: Suite, i: number) => STRYKER(s, i).split('\n').filter((l) => /^\[(Survived|Killed)\]/.test(l)).length;
const testsPassed = (s: Suite) => Number(/Tests\s+(\d+) passed/.exec(TEST_TXT[s])![1]);
const EV_STATUSES = [...TEST_SRC['exact-values'].matchAll(/it\.each\(\[([\d, ]+)\]\)/g)].flatMap((m) => m[1].split(', ').map(Number));

// Every number the narration says, checked against the data before recording
const SPOKEN: [string, number, number][] = [
  ['suites', SUITES.length, 3],
  ...SUITES.flatMap((s) => (['lines', 'statements', 'branches', 'functions'] as const).map((k): [string, number, number] => [`${s} ${k} coverage %`, COV[s][k].pct, 100])),
  ...SUITES.map((s): [string, number, number] => [`${s} summary lines %`, SUM.suites[s].coverage.lines, 100]),
  ...SUITES.map((s): [string, number, number] => [`${s} summary branches %`, SUM.suites[s].coverage.branches, 100]),
  ...SUITES.map((s): [string, number, number] => [`${s} branches covered`, COV[s].branches.covered, 12]),
  ...SUITES.map((s): [string, number, number] => [`${s} branches total`, COV[s].branches.total, 12]),
  ...SUITES.map((s): [string, number, number] => [`${s} lines covered`, COV[s].lines.covered, 6]),
  ...SUITES.map((s): [string, number, number] => [`${s} lines total`, COV[s].lines.total, 6]),
  ['runs-only score, whole %', Math.round(ro.mutation.score), 18],
  ['type-checks score, whole %', Math.round(tc.mutation.score), 34],
  ['exact-values score %', ev.mutation.score, 100],
  ['runs-only tests', ro.tests, 4],
  ['type-checks tests', tc.tests, 3],
  ['exact-values tests', ev.tests, 17],
  ['mutants', ALL.length, 38],
  ...SUITES.map((s): [string, number, number] => [`${s} total mutants`, SUM.suites[s].mutation.total, 38]),
  ['runs-only killed', ro.mutation.killed, 7],
  ['runs-only survived', ro.mutation.survived, 31],
  ['type-checks killed', tc.mutation.killed, 13],
  ['type-checks survived', tc.mutation.survived, 25],
  ['exact-values killed', ev.mutation.killed, 38],
  ['exact-values survived', ev.mutation.survived, 0],
  ['shouldRetry mutants', ALL.filter((m) => fnOf(m) === 'shouldRetry').length, 22],
  ['retryDelay mutants', ALL.filter((m) => fnOf(m) === 'retryDelay').length, 15],
  ['DEFAULTS mutants', ALL.filter((m) => fnOf(m) === 'DEFAULTS').length, 1],
  ['Stryker runs per suite', SUM.runs, 2],
  ['runs-only shouldRetry survived', inFn('runs-only', 'shouldRetry', 'Survived').length, 21],
  ['type-checks shouldRetry survived', inFn('type-checks', 'shouldRetry', 'Survived').length, 21],
  ['exact-values shouldRetry killed', inFn('exact-values', 'shouldRetry', 'Killed').length, 22],
  ['shouldRetry mutants both weak suites killed', inFn('runs-only', 'shouldRetry', 'Killed').filter((m) => statusIn('type-checks', m).status === 'Killed').length, 1],
  ['runs-only retryDelay killed', roKilledRd.length, 6],
  ['runs-only retryDelay kills that throw on a valid call', throwsOnValid.length, 5],
  ['runs-only retryDelay kills that return undefined', returnsUndefined.length, 1],
  ['type-checks retryDelay killed', inFn('type-checks', 'retryDelay', 'Killed').length, 11],
  ['type-checks retryDelay survived', inFn('type-checks', 'retryDelay', 'Survived').length, 4],
  ['exact-values retryDelay killed', inFn('exact-values', 'retryDelay', 'Killed').length, 15],
  ['real baseMs', REAL.DEFAULTS.baseMs, 100],
  ['real maxMs', REAL.DEFAULTS.maxMs, 2000],
  ['real maxAttempts', REAL.DEFAULTS.maxAttempts, 5],
  ['shortest delay under Math.max', Math.min(...delays(mutated(MAX))), 2000],
  ['PLUS mutant / real, attempts 1-3', new Set([1, 2, 3].map((a) => mutated(PLUS).retryDelay(a) / REAL.retryDelay(a))).size === 1 ? mutated(PLUS).retryDelay(1) / REAL.retryDelay(1) : -1, 4],
  ['Stryker major version', Number(ENV['@stryker-mutator/core'].split('.')[0]), 10],
];
for (const [what, got, said] of SPOKEN) if (got !== said) throw new Error(`narration says ${said} for ${what}, data has ${got}`);
const checks: [string, boolean][] = [
  ['StrykerJS 10.1.1, Vitest 5.1.2', ENV['@stryker-mutator/core'] === '10.1.1' && ENV.vitest === '5.1.2'],
  ['every suite passes, with the test count of the summary', SUITES.every((s) => testsPassed(s) === SUM.suites[s].tests && /Test Files\s+1 passed/.test(TEST_TXT[s]))],
  ['shouldRetry: 408, 429, 5xx except 501', REAL.shouldRetry(408) && REAL.shouldRetry(429) && REAL.shouldRetry(500) && REAL.shouldRetry(599) && !REAL.shouldRetry(501) && !REAL.shouldRetry(404) && !REAL.shouldRetry(600)],
  ['retryDelay doubles from 100: 100, 200, 400, 800, 1600', delays(REAL).join() === '100,200,400,800,1600'],
  ['retryDelay throws a RangeError outside 1 to 5', [0, 6].every((a) => { try { REAL.retryDelay(a); return false; } catch (e) { return e instanceof RangeError; } })],
  ['the true mutant: 404 and 200 retry', mutated(TRUE).shouldRetry(404) && mutated(TRUE).shouldRetry(200)],
  ['the true mutant survives runs-only and type-checks, killed by "does not retry 200"', statusIn('runs-only', TRUE).status === 'Survived' && statusIn('type-checks', TRUE).status === 'Survived' && killer('exact-values', TRUE) === 'shouldRetry > does not retry 200'],
  ['=== 501: 501 retries, 503 does not; survives both weak suites', mutated(EQ501).shouldRetry(501) && !mutated(EQ501).shouldRetry(503) && ['runs-only', 'type-checks'].every((s) => statusIn(s as Suite, EQ501).status === 'Survived')],
  ['> 500: 500 no longer retries; survives both weak suites', !mutated(GT500).shouldRetry(500) && ['runs-only', 'type-checks'].every((s) => statusIn(s as Suite, GT500).status === 'Survived')],
  ['the shouldRetry mutant both killed is the empty body, returns undefined', inFn('runs-only', 'shouldRetry', 'Killed')[0].id === SR_BODY.id && mutated(SR_BODY).shouldRetry(404) === undefined],
  ['<= 1: retryDelay(1) throws, killed in runs-only', (() => { try { mutated(LE1).retryDelay(1); return false; } catch { return true; } })() && throwsOnValid.some((m) => m.id === LE1.id)],
  ['the empty retryDelay body is the one that returns undefined', returnsUndefined[0].id === RD_BODY.id],
  ['the throw removed: retryDelay(0) returns a number; survives runs-only, killed in type-checks', typeof mutated(NO_THROW).retryDelay(0) === 'number' && statusIn('runs-only', NO_THROW).status === 'Survived' && statusIn('type-checks', NO_THROW).status === 'Killed'],
  ['DEFAULTS emptied: NaN; survives runs-only, killed in type-checks', Number.isNaN(mutated(DEF).retryDelay(1)) && statusIn('runs-only', DEF).status === 'Survived' && statusIn('type-checks', DEF).status === 'Killed'],
  ['the 4 type-checks survivors are Math.max, /, +1, the empty message', inFn('type-checks', 'retryDelay', 'Survived').map((m) => m.id).sort().join() === TC_SURVIVORS.map((m) => m.id).sort().join()],
  ['the / mutant shrinks on each attempt', delays(mutated(DIV)).every((d, i, a) => i === 0 || d < a[i - 1])],
  ['the 3 value survivors return a number above 0 for the type-checks calls', [MAX, DIV, PLUS].every((m) => [mutated(m).retryDelay(1), mutated(m).retryDelay(5), mutated(m).retryDelay(3, { baseMs: 50, maxMs: 1000, maxAttempts: 3 })].every((d) => d > 0))],
  ['type-checks uses toThrow() with no argument', TEST_SRC['type-checks'].includes('.toThrow();') && !/toThrow\([^)]/.test(TEST_SRC['type-checks'])],
  ['exact-values checks 407 408 409 499 500 501 599 600', [407, 408, 409, 499, 500, 501, 599, 600].every((s) => EV_STATUSES.includes(s))],
  ['exact-values expects [100, 200, 400, 800]', TEST_SRC['exact-values'].includes('toEqual([100, 200, 400, 800])')],
  ['each value survivor changes attempts 1 to 4', [MAX, DIV, PLUS].every((m) => [1, 2, 3, 4].map((a) => mutated(m).retryDelay(a)).join() !== '100,200,400,800')],
  ['exact-values kills the 3 value survivors with the doubling test, the message with the range test', [MAX, DIV, PLUS].every((m) => killer('exact-values', m) === 'retryDelay > doubles the delay on each attempt') && killer('exact-values', MSG) === 'retryDelay > rejects an attempt out of range, with the range in the message'],
  ['runs-only wraps the out-of-range call in try/catch', /try \{\s+retryDelay\(0\);\s+\} catch/.test(TEST_SRC['runs-only'])],
  ['the 2 Stryker runs per suite agree', SUITES.every((s) => new Set(strykerScores(s)).size === 1 && statusList(s, 1) === statusList(s, 2))],
  ['the measure sorts survivors by line and column', MEASURE.includes('.sort((a, b) => a.line - b.line || a.column - b.column')],
  ['the workflow fails if summary.json changes', WORKFLOW.includes('git diff --exit-code results/summary.json')],
  ['perTest coverage analysis', CONFIG.includes("coverageAnalysis: 'perTest'")],
];
for (const [what, ok] of checks) if (!ok) throw new Error(`narration says: ${what}`);

function speech(text: string) {
  if (FAST) return { wav: '', seconds: 0.3 };
  const dir = path.join(outDir, 'audio');
  fs.mkdirSync(dir, { recursive: true });
  const wav = path.join(dir, crypto.createHash('sha1').update(VOICE_KEY + SPEED + text).digest('hex').slice(0, 12) + '.wav');
  if (!fs.existsSync(wav)) {
    if (!NARRATE) throw new Error(`no clip for "${text}" and no NARRATE command`);
    execFileSync(NARRATE, [...(VOICE ? ['-v', VOICE] : []), '-s', SPEED, '-o', wav, text]);
  }
  const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' }));
  return { wav, seconds };
}

type Stage = (fn: string, ...args: unknown[]) => Promise<void>;
type Step = { ch?: string; cap: string; say: string; act?: (S: Stage, page: Page) => Promise<unknown> };

const COLOR: Record<Suite, string> = { 'runs-only': 'r', 'type-checks': 'w', 'exact-values': 'g' };
const pctTxt = (n: number) => `${n}%`;
const GROUPS: [string, number][] = [['DEFAULTS', 1], ['shouldRetry', 22], ['retryDelay', 15]];
const marks = (s: Suite) => MUTANTS[s].map((m) => (m.status === 'Survived' ? 'S' : 'K')).join('');
const gridRow = (s: Suite): [string, string, string] => [s, marks(s), `<span class="g">${SUM.suites[s].mutation.killed}</span> <span class="m">/ ${ALL.length}</span> <span class="${COLOR[s]}">${pctTxt(SUM.suites[s].mutation.score)}</span>`];
const showGrid = (S: Stage, title: string, sub: string, suites: Suite[] = SUITES) => S('grid', title, sub, GROUPS, suites.map(gridRow));
const showFile = async (S: Stage, s: Suite, cls = 'dense fit') => {
  await S('clear');
  await S('term', 't', `tests/${s}/retry.test.ts · ${SUM.suites[s].tests} tests`, 'blue', cls);
  const body = TEST_SRC[s].slice(TEST_SRC[s].indexOf('describe(')).trimEnd();
  await S('code', 't', cls ? body.split('\n').filter((l) => l.trim()).join('\n') : body);
};
const MODULE = SRC.slice(SRC.indexOf('export const DEFAULTS')).trimEnd();
const showModule = async (S: Stage) => {
  await S('clear');
  await S('term', 'm', 'src/retry.ts', 'blue');
  await S('code', 'm', MODULE);
};
const showDiff = async (S: Stage, id: string, m: Mutant) => {
  const [a, b] = diff(m);
  await S('code', id, a, 'del');
  await S('code', id, b, 'ins');
};
const COV_KEYS = ['statements', 'branches', 'functions', 'lines'] as const;
const covTable = () => [`${''.padEnd(14)}${COV_KEYS.map((k) => k.padStart(12)).join('')}`, '', ...SUITES.map((s) => `${s.padEnd(14)}${COV_KEYS.map((k) => `${COV[s][k].covered}/${COV[s][k].total}`.padStart(12)).join('')}`), '', `${''.padEnd(14)}${COV_KEYS.map(() => '100%'.padStart(12)).join('')}`].join('\n');
const table = () => {
  const head = `${'suite'.padEnd(15)}${'tests'.padStart(6)}${'lines'.padStart(8)}${'branches'.padStart(10)}${'mutation score'.padStart(17)}${'survived'.padStart(11)}`;
  return [head, '', ...SUITES.map((s) => { const x = SUM.suites[s]; return `${s.padEnd(15)}${String(x.tests).padStart(6)}${pctTxt(x.coverage.lines).padStart(8)}${pctTxt(x.coverage.branches).padStart(10)}${pctTxt(x.mutation.score).padStart(17)}${`${x.mutation.survived} / ${x.mutation.total}`.padStart(11)}`; })].join('\n');
};
const seqCells = (vals: number[], ref?: number[]): [string, string, boolean][] => vals.map((v, i) => [fmtMs(v), ref && v !== ref[i] ? 'fail' : 'fg', !!ref && v !== ref[i]]);
const showDelays = async (S: Stage, sub: string) => {
  await S('clear');
  await S('seq', 'retryDelay(attempt) in ms', sub, [['attempt', ATTEMPTS.map((a) => [String(a), 'muted', false])], ['real', seqCells(delays(REAL))]]);
};

const steps: Step[] = [
  {
    ch: 'The problem',
    cap: '3 test suites · 1 module · 100% line and branch coverage each',
    say: 'Three test suites for the same module all reach one hundred percent line and branch coverage. So by the usual measure, they are equally good.',
    act: (S) => S('card', `<h1>3 suites · 1 module</h1><div class="cols">${SUITES.map((s, i) => `<div class="col" id="c${i}"><span class="mono">${s}</span><b class="g">${pctTxt(SUM.suites[s].coverage.lines)}</b><span>line and branch coverage</span></div>`).join('')}</div>`),
  },
  {
    cap: `Mutation score: ${SUITES.map((s) => pctTxt(SUM.suites[s].mutation.score)).join(' · ')}`,
    say: 'Their mutation scores are eighteen percent, thirty-four percent, and a hundred percent.',
    act: async (S) => {
      for (const [i, s] of SUITES.entries()) await S('append', `#c${i}`, `<b class="${COLOR[s]}" style="margin-top:24px">${pctTxt(SUM.suites[s].mutation.score)}</b><span>mutation score</span>`);
    },
  },
  {
    cap: 'One change: 404 now says "retry" · two suites still pass',
    say: 'Here is one bug that two of them let through. A change that makes every HTTP status worth a retry, four oh four included. Both weak suites still passed.',
    act: async (S) => {
      await S('clear');
      await S('term', 'h', 'src/retry.ts · one change', 'fail', 'big');
      await showDiff(S, 'h', TRUE);
      await S('code', 'h', `\nshouldRetry(404)   real: ${REAL.shouldRetry(404)}   mutant: ${mutated(TRUE).shouldRetry(404)}\n`);
      for (const s of SUITES) await S('code', 'h', `${s.padEnd(14)}${statusIn(s, TRUE).status === 'Survived' ? 'all tests passed · survived' : 'a test failed · killed'}`);
      await S('mark', 'h', 'runs-only');
      await S('mark', 'h', 'type-checks');
    },
  },
  {
    cap: 'Coverage: the code ran · mutation score: a test would notice a bug',
    say: 'Coverage tells you which lines ran during the tests. It does not tell you if a test would fail when those lines are wrong. That is what a mutation score measures.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>Coverage</h1><h2>which lines ran during the tests</h2><h1 style="margin-top:64px">Mutation score</h1><h2>would a test fail if those lines were wrong?</h2>');
    },
  },
  {
    cap: 'In this video',
    say: 'In this video: the module and the three suites. Coverage, a hundred percent for all three. What mutation testing does. What each suite let through. And how to run it on your own code.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>In this video</h1><ul><li><b>1</b>the module and 3 suites</li><li><b>2</b>coverage: 100% for all three</li><li><b>3</b>what mutation testing does</li><li><b>4</b>what each suite let through</li><li><b>5</b>run it on your code · limits · what I would do</li></ul>');
    },
  },

  {
    ch: 'The module',
    cap: 'src/retry.ts · 2 functions an HTTP client needs',
    say: 'The module is retry dot T S. Two functions that a real HTTP client needs.',
    act: (S) => showModule(S),
  },
  {
    cap: 'shouldRetry(status): yes for 408 and 429, and every 5xx except 501',
    say: 'Should retry takes an HTTP status, and says if it is worth another try. Yes for four oh eight, and four twenty-nine. Yes for any five hundred error, except five oh one, because the server will never support that request.',
    act: async (S) => {
      await S('mark', 'm', 'status === 408');
      await S('mark', 'm', 'status !== 501');
    },
  },
  {
    cap: `retryDelay(attempt): ${delays(REAL).slice(0, 3).join(', ')} … capped at ${REAL.DEFAULTS.maxMs} ms`,
    say: 'Retry delay gives the wait before each attempt. It starts at a hundred milliseconds, doubles each time, and stops at two thousand.',
    act: async (S) => {
      await S('mark', 'm', 'export const DEFAULTS');
      await S('mark', 'm', 'Math.min');
    },
  },
  {
    cap: `attempt outside 1 to ${REAL.DEFAULTS.maxAttempts}: a RangeError, with the range in the message`,
    say: 'And it throws a range error when the attempt is outside one to five, with the range in the message.',
    act: (S) => S('mark', 'm', 'throw new RangeError'),
  },
  {
    cap: 'Small, but each line is a decision',
    say: 'It is small, but each line is a decision. A wrong boundary here means a retry that can never succeed, or no wait between retries.',
    act: async (S) => {
      await S('mark', 'm', 'status >= 500');
      await S('mark', 'm', 'attempt < 1');
    },
  },

  {
    ch: 'Three suites, same calls',
    cap: 'Each suite reaches every line and branch · they differ in what they check',
    say: 'I wrote three test suites for it. Each one calls both functions with inputs that reach every line and every branch. They differ only in what they check.',
    act: async (S) => {
      await S('clear');
      await S('card', `<h1>3 suites, same module</h1><div class="cols">${SUITES.map((s) => `<div class="col"><b class="${COLOR[s]}">${s}</b><span>${SUM.suites[s].tests} tests</span></div>`).join('')}</div>`);
    },
  },
  {
    cap: `runs-only: ${ro.tests} tests · each checks toBeDefined()`,
    say: 'The first suite, runs only, has four tests. Each one checks that something came back, with to be defined.',
    act: async (S) => {
      await showFile(S, 'runs-only');
      await S('mark', 't', 'shouldRetry(408)).toBeDefined()');
    },
  },
  {
    cap: 'true is defined · so is false',
    say: 'True is defined. False is defined too. So these tests pass, whatever should retry answers.',
    act: async (S) => {
      await S('mark', 't', 'shouldRetry(404)');
      await S('mark', 't', 'shouldRetry(501)');
    },
  },
  {
    cap: 'The out-of-range call sits in a try/catch',
    say: 'The out of range call sits in a try catch. If it throws, the catch checks that the error is defined. If it does not throw, nothing is checked, and the test still passes.',
    act: async (S) => {
      await S('mark', 't', 'retryDelay(0);');
      await S('mark', 't', 'expect(error).toBeDefined()');
    },
  },
  {
    cap: `type-checks: ${tc.tests} tests · a boolean, a delay above 0, a throw`,
    say: 'The second suite, type checks, has three tests. Should retry returns a boolean. Retry delay returns a number above zero. And bad input throws.',
    act: async (S) => {
      await showFile(S, 'type-checks', '');
      await S('mark', 't', "toBe('boolean')");
      await S('mark', 't', 'retryDelay(1)).toBeGreaterThan(0)');
      await S('mark', 't', 'retryDelay(0)).toThrow()');
    },
  },
  {
    cap: 'toThrow() with no argument: any error passes',
    say: 'Note that to throw has no argument. Any error passes, whatever its message.',
    act: async (S) => {
      await S('mark', 't', 'retryDelay(0)).toThrow()');
      await S('mark', 't', 'retryDelay(6)).toThrow()');
    },
  },
  {
    cap: `exact-values: ${ev.tests} tests · the exact result at each boundary`,
    say: 'The third suite, exact values, has seventeen tests. It checks the exact answer, at each boundary.',
    act: async (S) => {
      await showFile(S, 'exact-values');
      await S('mark', 't', "it.each([408");
      await S('mark', 't', "it.each([200");
    },
  },
  {
    cap: '407 408 409 · 499 500 501 · 599 600: both sides of each edge',
    say: 'Statuses on both sides of each edge. Four oh seven, four oh eight, and four oh nine. Four ninety-nine, five hundred, and five oh one. Five ninety-nine, and six hundred.',
    act: async (S) => {
      await S('mark', 't', "it.each([408");
      await S('mark', 't', "it.each([200");
    },
  },
  {
    cap: 'retryDelay: attempts 1 to 4 · the cap · the full error message',
    say: 'For retry delay, it checks the delay for attempts one to four, the cap, and the full error message.',
    act: async (S) => {
      await S('mark', 't', 'toEqual([100, 200, 400, 800])');
      await S('mark', 't', "toBe(2000);");
      await S('mark', 't', "got 0'));");
    },
  },
  {
    cap: 'All 3 suites pass',
    say: 'All three suites pass.',
    act: async (S) => {
      await S('clear');
      for (const s of SUITES) {
        await S('term', s, `${s} · npx vitest run`, 'pass');
        await S('code', s, TEST_TXT[s].split('\n').filter((l) => /^\s+(Test Files|Tests)\s/.test(l)).map((l) => l.trim()).join('\n'));
      }
    },
  },

  {
    ch: 'Coverage: 100% for all three',
    cap: 'Vitest v8 coverage: 100% statements, branches, functions, lines',
    say: 'Now coverage. Vitest, with the V eight provider, reports a hundred percent of statements, branches, functions, and lines. For each suite.',
    act: async (S) => {
      await S('clear');
      await S('term', 'c', 'npx vitest run --coverage · coverage-summary.json', 'pass', 'big');
      await S('code', 'c', covTable());
    },
  },
  {
    cap: `${COV['runs-only'].branches.covered} of ${COV['runs-only'].branches.total} branches · ${COV['runs-only'].lines.covered} of ${COV['runs-only'].lines.total} lines · in every suite`,
    say: 'Twelve of twelve branches, and six of six lines, in every suite.',
    act: async (S) => {
      for (const s of SUITES) await S('mark', 'c', s);
    },
  },
  {
    cap: 'By coverage, the 3 suites are the same',
    say: 'By coverage, the three suites are identical. A coverage gate set at a hundred percent would pass all of them.',
    act: async (S) => {
      await S('clear');
      await S('chart', 'Line and branch coverage', 'npx vitest run --coverage · results/&lt;suite&gt;/coverage-summary.json');
      for (const s of SUITES) await S('bar', s, COV[s].branches.pct, 100, 'pass', '%');
    },
  },
  {
    cap: 'Coverage counts what ran · not what was checked',
    say: 'That is because coverage counts what ran. Every call ran, in every suite. Whether any test looked at the result is not part of the number.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>Coverage counts what ran</h1><h2>every call ran, in every suite</h2><p>whether a test looked at the result is not part of the number</p>');
    },
  },

  {
    ch: 'What mutation testing does',
    cap: 'Change one thing · run the tests · put it back',
    say: 'A mutation testing tool makes one small change to the code, runs the tests, and puts the change back. Each changed copy is called a mutant.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>Mutation testing</h1><ul><li><b>1</b>make one small change to the code<span>a mutant</span></li><li><b>2</b>run the tests</li><li><b>3</b>put the change back, and do the next one</li></ul>');
    },
  },
  {
    cap: '< to <= · a condition to true · Math.min to Math.max · an empty string',
    say: 'It flips a less than to less than or equal. It replaces a condition with true. It swaps math min for math max. It empties a string.',
    act: async (S) => {
      await S('clear');
      await S('term', 'x', 'four of the mutants Stryker made from src/retry.ts', 'warn');
      for (const m of [LE1, TRUE, MAX, MSG]) {
        await showDiff(S, 'x', m);
        await S('code', 'x', ' ');
      }
    },
  },
  {
    cap: 'A test fails: killed · every test passes: survived',
    say: 'If a test fails, the mutant is killed. The suite would catch that bug. If every test passes, the mutant survived. The suite would let that bug through.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>Each mutant</h1><div class="cols"><div class="col"><b class="g">killed</b><span>a test failed: the suite would catch that bug</span></div><div class="col"><b class="r">survived</b><span>every test passed: the suite would let that bug through</span></div></div>');
    },
  },
  {
    cap: 'Mutation score = mutants killed ÷ all mutants',
    say: 'The mutation score is the share of mutants killed.',
    act: (S) => S('append', '.card', '<h2 style="margin-top:56px">mutation score = <span class="g">killed</span> ÷ all mutants</h2>'),
  },
  {
    cap: `StrykerJS ${ENV['@stryker-mutator/core']} with the Vitest runner · ${ALL.length} mutants`,
    say: 'I used Stryker J S, version ten, with its Vitest runner. It made thirty-eight mutants from this module.',
    act: async (S) => {
      await S('clear');
      await S('grid', `${ALL.length} mutants from src/retry.ts`, `StrykerJS ${ENV['@stryker-mutator/core']} · default mutators`, GROUPS, [['mutants', '.'.repeat(ALL.length), `${ALL.length}`]]);
    },
  },
  {
    cap: '22 in shouldRetry · 15 in retryDelay · 1 in the DEFAULTS object',
    say: 'Twenty-two in should retry. Fifteen in retry delay. And one in the defaults object.',
    act: async (S) => (await S('clear'), S('grid', `${ALL.length} mutants from src/retry.ts`, `StrykerJS ${ENV['@stryker-mutator/core']} · default mutators`, GROUPS.map(([g, n]) => [`${g} · ${n}`, n]), [['mutants', '.'.repeat(ALL.length), `${ALL.length}`]])),
  },
  {
    cap: `Each suite ran against all ${ALL.length} · ${SUM.runs} times · the same status both times`,
    say: 'Each suite ran against all thirty-eight, twice. Every mutant had the same status in both runs.',
    act: async (S) => {
      await S('clear');
      await S('term', 'r', 'npx stryker run · results/&lt;suite&gt;/stryker-1.txt and stryker-2.txt', 'blue');
      const txt = STRYKER('runs-only', 1).split('\n');
      const h = txt.findIndex((l) => l.startsWith('File      |'));
      await S('code', 'r', `${''.padEnd(22)}${txt[h - 1]}\n${''.padEnd(22)}${txt[h]}`);
      for (const s of SUITES) for (const i of [1, 2]) await S('code', 'r', `${`${s} run ${i}`.padEnd(22)}${STRYKER(s, i).split('\n').find((l) => l.startsWith('All files'))}`);
    },
  },

  {
    ch: 'The scores',
    cap: 'Each square is one mutant · green: killed · red: survived',
    say: 'Here are the results. Each square is one mutant. Green is killed. Red survived.',
    act: async (S) => {
      await S('clear');
      await showGrid(S, `${ALL.length} mutants per suite`, 'results/&lt;suite&gt;/mutation.json · <span class="g">killed</span> · <span class="r">survived</span>');
    },
  },
  {
    cap: `runs-only: ${ro.mutation.killed} killed, ${ro.mutation.survived} survived · ${pctTxt(ro.mutation.score)}`,
    say: 'Runs only killed seven, and thirty-one survived. Seven of thirty-eight is eighteen percent.',
    act: (S) => S('gridrows', [0]),
  },
  {
    cap: `type-checks: ${tc.mutation.killed} killed, ${tc.mutation.survived} survived · ${pctTxt(tc.mutation.score)}`,
    say: 'Type checks killed thirteen. Twenty-five survived. Thirty-four percent.',
    act: (S) => S('gridrows', [1]),
  },
  {
    cap: `exact-values: ${ev.mutation.killed} killed, ${ev.mutation.survived} survived · ${pctTxt(ev.mutation.score)}`,
    say: 'Exact values killed all thirty-eight.',
    act: (S) => S('gridrows', [2]),
  },
  {
    cap: 'The same coverage · 3 different mutation scores',
    say: 'Coverage gave all three the same number. The mutation score separates them.',
    act: async (S) => {
      await S('clear');
      await S('term', 's', 'results/summary.json', 'blue', 'big');
      await S('code', 's', table());
      for (const s of SUITES) await S('mark', 's', s);
    },
  },

  {
    ch: 'shouldRetry: what survived',
    cap: `shouldRetry: 21 of 22 survived in both weak suites`,
    say: 'Start with should retry. Twenty-one of its twenty-two mutants survived, in both weak suites.',
    act: async (S) => {
      await S('clear');
      await showGrid(S, 'shouldRetry: 22 mutants', '<span class="g">killed</span> · <span class="r">survived</span>');
      await S('gridgroups', [1]);
      await S('gridrows', [0, 1]);
    },
  },
  {
    cap: '|| replaced with true: every status retries, 404 and 200 too',
    say: 'Stryker replaced the first condition with true. Now every status says retry. Four oh four, two hundred, all of them.',
    act: async (S) => {
      await S('clear');
      await S('term', 'd', 'src/retry.ts:11 · ConditionalExpression', 'fail', 'big');
      await showDiff(S, 'd', TRUE);
      await S('code', 'd', `\n${'status'.padEnd(10)}${'real'.padEnd(10)}mutant`);
      for (const st of [200, 404, 501]) await S('code', 'd', `${String(st).padEnd(10)}${String(REAL.shouldRetry(st)).padEnd(10)}${mutated(TRUE).shouldRetry(st)}`);
      await S('mark', 'd', '404 ');
    },
  },
  {
    cap: 'runs-only: true is defined · type-checks: true is a boolean',
    say: 'Runs only passed, because true is defined. Type checks passed, because true is still a boolean.',
    act: async (S) => {
      await S('clear');
      await S('term', 'a', 'runs-only', 'fail', 'big');
      await S('code', 'a', "expect(shouldRetry(404))\n  .toBeDefined();\n\n→ true: passes");
      await S('term', 'b', 'type-checks', 'fail', 'big');
      await S('code', 'b', "expect(typeof shouldRetry(status))\n  .toBe('boolean');\n\n→ 'boolean': passes");
      await S('mark', 'a', 'passes');
      await S('mark', 'b', 'passes');
    },
  },
  {
    cap: '!== 501 flipped to === 501: 501 is the only 5xx that retries',
    say: 'Flip not equal five oh one, to equal five oh one. Now the one error that should never retry is the only five hundred error that does.',
    act: async (S) => {
      await S('clear');
      await S('term', 'd', 'src/retry.ts:12 · EqualityOperator', 'fail', 'big');
      await showDiff(S, 'd', EQ501);
      await S('code', 'd', `\n${'status'.padEnd(10)}${'real'.padEnd(10)}mutant`);
      for (const st of [500, 501, 503]) await S('code', 'd', `${String(st).padEnd(10)}${String(REAL.shouldRetry(st)).padEnd(10)}${mutated(EQ501).shouldRetry(st)}`);
      for (const s of ['runs-only', 'type-checks'] as Suite[]) await S('code', 'd', `${s}: ${statusIn(s, EQ501).status.toLowerCase()}`);
    },
  },
  {
    cap: '>= 500 changed to > 500: a plain 500 is no longer retried',
    say: 'Change greater or equal five hundred, to greater than, and a plain five hundred error is no longer retried. Both suites passed again.',
    act: async (S) => {
      await S('clear');
      await S('term', 'd', 'src/retry.ts:12 · EqualityOperator', 'fail', 'big');
      await showDiff(S, 'd', GT500);
      await S('code', 'd', `\n${'status'.padEnd(10)}${'real'.padEnd(10)}mutant`);
      await S('code', 'd', `${'500'.padEnd(10)}${String(REAL.shouldRetry(500)).padEnd(10)}${mutated(GT500).shouldRetry(500)}`);
      for (const s of ['runs-only', 'type-checks'] as Suite[]) await S('code', 'd', `${s}: ${statusIn(s, GT500).status.toLowerCase()}`);
    },
  },
  {
    cap: 'The 1 mutant both suites killed: an empty body that returns undefined',
    say: 'The one mutant both suites killed empties the function body. It returns undefined. That fails to be defined, and it is not a boolean.',
    act: async (S) => {
      await S('clear');
      await S('term', 'd', 'src/retry.ts:10 · BlockStatement · killed', 'pass');
      await showDiff(S, 'd', SR_BODY);
      await S('code', 'd', '');
      for (const s of ['runs-only', 'type-checks'] as Suite[]) await S('code', 'd', `${s.padEnd(13)}${statusIn(s, SR_BODY).statusReason!.split('\n')[0]}`);
    },
  },
  {
    cap: 'exact-values killed all 22 · each test names the answer it expects',
    say: 'Exact values killed all twenty-two. The test, does not retry two hundred, expects false. The true mutant returns true, so the test fails, and the mutant is killed.',
    act: async (S) => {
      await S('clear');
      await S('term', 'k', 'exact-values · the test that killed each mutant', 'pass');
      for (const m of [TRUE, EQ501, GT500]) await S('code', 'k', `${LABEL(m).padEnd(22)}${killer('exact-values', m)}`);
      await S('mark', 'k', 'does not retry 200');
    },
  },

  {
    ch: 'retryDelay: crashes count',
    cap: `runs-only killed ${roKilledRd.length} of 15 retryDelay mutants, with no value checked`,
    say: 'Now retry delay. Runs only killed six of its fifteen mutants, without checking a single value. How?',
    act: async (S) => {
      await S('clear');
      await S('term', 'k', 'runs-only · the retryDelay mutants it killed · why the test failed', 'warn');
      for (const m of roKilledRd) await S('code', 'k', `${LABEL(m).padEnd(32)}${m.statusReason!.split('\n')[0]}`);
    },
  },
  {
    cap: 'attempt < 1 changed to attempt <= 1: retryDelay(1) throws',
    say: 'Change attempt less than one, to less than or equal, and retry delay of one throws. That call is outside any try catch, so the test fails.',
    act: (S) => S('mark', 'k', 'attempt <= 1 '),
  },
  {
    cap: `${throwsOnValid.length} made a valid call throw · ${returnsUndefined.length} returned undefined`,
    say: 'Five of the six made a valid call throw. The sixth emptied the function, so it returned undefined.',
    act: async (S) => {
      for (const m of throwsOnValid) await S('mark', 'k', `${LABEL(m).padEnd(32)}${m.statusReason!.split('\n')[0]}`);
    },
  },
  {
    cap: 'A crash fails a test, even a test that checks nothing',
    say: 'A test fails when the code under it crashes, even when the test checks nothing. That is why a suite that only calls the code still scores above zero.',
    act: async (S) => {
      await S('clear');
      await S('card', `<h1>A crash fails a test</h1><h2>even a test that checks nothing</h2><p>runs-only scores <span class="r">${pctTxt(ro.mutation.score)}</span>, not 0%</p>`);
    },
  },
  {
    cap: 'The throw removed: retryDelay(0) returns a number · runs-only passes',
    say: 'And the try catch hides the opposite bug. Remove the throw, and retry delay of zero returns a number. The catch never runs, and runs only still passes.',
    act: async (S) => {
      await S('clear');
      await S('term', 'd', 'src/retry.ts:17 · BlockStatement', 'fail');
      await showDiff(S, 'd', NO_THROW);
      await S('code', 'd', `\nretryDelay(0)   real: RangeError   mutant: ${fmtMs(mutated(NO_THROW).retryDelay(0))}\n`);
      for (const s of ['runs-only', 'type-checks'] as Suite[]) await S('code', 'd', `${s.padEnd(13)}${statusIn(s, NO_THROW).status.toLowerCase()}`);
      await S('mark', 'd', 'runs-only');
    },
  },
  {
    cap: 'DEFAULTS emptied: every default delay is NaN · NaN is defined',
    say: 'One more. Empty the defaults object, and every default delay becomes not a number. Not a number is defined, so runs only passes. Type checks caught it, because not a number is not above zero.',
    act: async (S) => {
      await S('clear');
      await S('term', 'd', 'src/retry.ts:7 · ObjectLiteral', 'fail');
      await showDiff(S, 'd', DEF);
      await S('code', 'd', `\nretryDelay(1)   real: ${REAL.retryDelay(1)}   mutant: ${mutated(DEF).retryDelay(1)}\n`);
      for (const s of ['runs-only', 'type-checks'] as Suite[]) await S('code', 'd', `${s.padEnd(13)}${statusIn(s, DEF).status.toLowerCase()}${statusIn(s, DEF).statusReason ? ' · ' + statusIn(s, DEF).statusReason!.split('\n')[0] : ''}`);
    },
  },

  {
    ch: 'type-checks: 4 survivors',
    cap: 'type-checks killed 11 of 15 retryDelay mutants · 4 survived',
    say: 'Type checks did better on retry delay. It killed eleven of the fifteen. Four survived.',
    act: async (S) => {
      await S('clear');
      await S('term', 'x', 'type-checks · the 4 retryDelay mutants that survived', 'fail', 'fit');
      for (const m of TC_SURVIVORS) {
        await showDiff(S, 'x', m);
        await S('code', 'x', ' ');
      }
    },
  },
  {
    cap: `Math.min to Math.max: every delay is at least ${REAL.DEFAULTS.maxMs} ms`,
    say: 'Math min changed to math max. The cap becomes a minimum, so every delay is at least two thousand milliseconds.',
    act: async (S) => {
      await showDelays(S, 'the real module, and each mutant · red: a different delay');
      await S('seqrow', 'Math.max', seqCells(delays(mutated(MAX)), delays(REAL)));
    },
  },
  {
    cap: '* changed to /: the delay shrinks on each attempt',
    say: 'Times changed to divide. The delay shrinks on each attempt, instead of growing.',
    act: (S) => S('seqrow', 'baseMs / 2 **', seqCells(delays(mutated(DIV)), delays(REAL))),
  },
  {
    cap: 'attempt - 1 changed to attempt + 1: 4 times longer, up to the cap',
    say: 'Attempt minus one, changed to attempt plus one. Every delay is four times longer, up to the cap.',
    act: (S) => S('seqrow', 'attempt + 1', seqCells(delays(mutated(PLUS)), delays(REAL))),
  },
  {
    cap: 'Each one is a number above 0, so toBeGreaterThan(0) passes',
    say: 'Each of these still returns a number above zero. So greater than zero passes, every time.',
    act: async (S) => {
      await S('clear');
      await S('term', 'g', 'tests/type-checks/retry.test.ts', 'fail', 'big');
      await S('code', 'g', TEST_SRC['type-checks'].split('\n').filter((l) => /retryDelay\([15]\)\)\.toBeGreaterThan/.test(l)).map((l) => l.trim()).join('\n'));
      await S('code', 'g', `\n${''.padEnd(16)}${'attempt 1'.padStart(11)}${'attempt 5'.padStart(11)}`);
      for (const m of [MAX, DIV, PLUS]) await S('code', 'g', `${LABEL(m).padEnd(16)}${[1, 5].map((a) => fmtMs(mutated(m).retryDelay(a)).padStart(11)).join('')}`);
      await S('code', 'g', '\nall above 0: passes');
      await S('mark', 'g', 'all above 0');
    },
  },
  {
    cap: 'The error message emptied: toThrow() passes on any error',
    say: 'The fourth empties the error message. To throw, with no argument, passes on any error, so the suite never sees that the message is gone.',
    act: async (S) => {
      await S('clear');
      await S('term', 'd', 'src/retry.ts:18 · StringLiteral', 'fail', 'fit');
      await showDiff(S, 'd', MSG);
      await S('code', 'd', `\n${TEST_SRC['type-checks'].split('\n').filter((l) => l.includes('.toThrow()')).map((l) => l.trim()).join('\n')}\n\ntype-checks: ${statusIn('type-checks', MSG).status.toLowerCase()}`);
      await S('mark', 'd', 'retryDelay(0)).toThrow()');
    },
  },
  {
    cap: 'exact-values killed all 4 · each test names the value it expects',
    say: 'Exact values killed all four. The doubling test expects one hundred, two hundred, four hundred, and eight hundred. Each of the three changes at least one of them. And the range test checks the message.',
    act: async (S) => {
      await S('clear');
      await S('term', 'k', 'exact-values · the test that killed each mutant', 'pass');
      for (const m of TC_SURVIVORS) await S('code', 'k', `${LABEL(m).padEnd(18)}${killer('exact-values', m).replace('retryDelay > ', '')}`);
      await S('code', 'k', `\n${TEST_SRC['exact-values'].split('\n').find((l) => l.includes('toEqual([100, 200, 400, 800])'))!.trim()}`);
      await S('mark', 'k', 'toEqual([100, 200, 400, 800])');
    },
  },

  {
    ch: 'Run it on your code',
    cap: 'npm i -D @stryker-mutator/core @stryker-mutator/vitest-runner',
    say: 'To run it on your own code, install Stryker, and the runner plugin for your test framework. For Vitest, that is the Vitest runner.',
    act: async (S) => {
      await S('clear');
      await S('term', 'i', 'your terminal', 'pass', 'big');
      await S('type', 'i', 'npm i -D @stryker-mutator/core @stryker-mutator/vitest-runner');
    },
  },
  {
    cap: 'stryker.config.mjs: the runner, the files to mutate, the reporters',
    say: 'The config names the test runner, the files to mutate, the coverage analysis, and the reporters. Per test coverage analysis runs only the tests that reach each mutant.',
    act: async (S) => {
      await S('clear');
      await S('term', 'c', 'stryker.config.mjs · without the SUITE switch', 'blue', 'big');
      await S('code', 'c', "export default {\n  testRunner: 'vitest',\n  mutate: ['src/**/*.ts'],\n  coverageAnalysis: 'perTest',\n  reporters: ['clear-text', 'json', 'html'],\n};");
      await S('mark', 'c', 'perTest');
    },
  },
  {
    cap: 'npx stryker run: a score per file · an HTML report',
    say: 'Then run Stryker. It prints a score per file, and writes an H T M L report that shows each mutant in the source.',
    act: async (S) => {
      await S('clear');
      await S('term', 'r', 'npx stryker run · runs-only', 'warn');
      const txt = STRYKER('runs-only', 1).split('\n');
      const i = txt.findIndex((l) => l.startsWith('----------|------------------'));
      await S('code', 'r', txt.slice(i, i + 7).join('\n'));
      await S('mark', 'r', 'All files');
    },
  },
  {
    cap: 'This repo: SUITE=<suite> picks one suite, against the same mutants',
    say: 'In this repository, a suite variable picks one of the three suites, so each one runs against the same mutants.',
    act: async (S) => {
      await S('clear');
      await S('term', 'c', 'stryker.config.mjs', 'blue');
      await S('code', 'c', CONFIG.trim());
      await S('mark', 'c', 'const suite');
      await S('mark', 'c', "mutate: ['src/**/*.ts']");
    },
  },
  {
    cap: 'Start with 1 module where a wrong boundary costs money or pages someone',
    say: 'Start with one module, where a wrong boundary costs money, or pages someone. Not the whole repository.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>Start with one module</h1><h2>where a wrong boundary costs money, or pages someone</h2><p>not the whole repository</p>');
    },
  },

  {
    ch: 'What did not work',
    cap: 'Two Stryker runs "differed": only the order in the JSON changed',
    say: 'One thing that did not work. The first version of the measure script said that two Stryker runs differed. Every mutant had the same status. Only the order of the mutants in the JSON report had changed.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>"the 2 Stryker runs differ"</h1><h2>every mutant had the same status</h2><p>only the order of the mutants in the JSON report changed</p>');
    },
  },
  {
    cap: 'Now: sort the survivors by line and column, then compare',
    say: 'The script now sorts the survivors by line and column, before it compares the runs.',
    act: async (S) => {
      await S('clear');
      await S('term', 'm', 'scripts/measure.mjs', 'blue', 'dense');
      const lines = MEASURE.split('\n');
      await S('code', 'm', lines.slice(lines.findIndex((l) => l.startsWith('function mutation')), lines.findIndex((l) => l.startsWith('function mutation')) + 18).join('\n'));
      await S('mark', 'm', '.sort((a, b)');
    },
  },

  {
    ch: 'Limits',
    cap: 'One small module · suites written by hand',
    say: 'Now the limits. One small module, and three suites I wrote by hand. Real suites mix all three styles.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>Limits</h1><ul id="lim"><li><b>-</b>one small module, 3 hand-written suites<span>real suites mix all three styles</span></li></ul>');
    },
  },
  {
    cap: "Stryker's default mutators only",
    say: 'Stryker\'s default mutators only. Other mutators make other mutants.',
    act: (S) => S('append', '#lim', "<li><b>-</b>Stryker's default mutators<span>other mutators make other mutants</span></li>"),
  },
  {
    cap: 'The point: coverage gives the same number for all three',
    say: 'The point is not the exact scores. It is that coverage gives the same number for all three.',
    act: (S) => S('append', '#lim', '<li><b>-</b>the point<span>coverage gives the same number for all three</span></li>'),
  },

  {
    ch: 'Try it',
    cap: 'Clone it, install, and run measure',
    say: 'To try it, clone the repository, install, and run measure. It runs each suite with coverage, runs Stryker twice per suite, fails if the two runs differ, and writes the results folder.',
    act: async (S) => {
      await S('clear');
      await S('term', 'a', 'your terminal', 'pass', 'big');
      await S('type', 'a', 'git clone https://github.com/qa-gary-parker/poc-coverage-vs-mutation-score');
      await S('type', 'a', 'npm ci');
      await S('type', 'a', 'npm run measure');
    },
  },
  {
    cap: 'Every number here comes from results/',
    say: 'Every number in this video comes from those files. Here is runs only. A hundred percent of lines and branches, seven killed, and thirty-one survived.',
    act: async (S) => {
      await S('clear');
      await S('term', 'j', 'results/summary.json · runs-only', 'blue');
      const { survivors, ...m } = ro.mutation as typeof ro.mutation & { survivors: unknown[] };
      await S('code', 'j', JSON.stringify({ tests: ro.tests, coverage: { lines: ro.coverage.lines, branches: ro.coverage.branches }, mutation: { ...m, survivors: `[${survivors.length} mutants]` } }, null, 2));
      await S('mark', 'j', '"lines"');
      await S('mark', 'j', '"killed"');
      await S('mark', 'j', '"survived"');
    },
  },
  {
    cap: 'CI: measure on main and each PR · fail if summary.json changes',
    say: 'And a GitHub Actions workflow runs the measure on main, and on every pull request. It fails if the summary changes.',
    act: async (S) => {
      await S('clear');
      await S('term', 'w', '.github/workflows/measure.yml', 'blue');
      await S('code', 'w', WORKFLOW.slice(WORKFLOW.indexOf('    steps:')).replace(/^ {4}/gm, '').trimEnd());
      await S('mark', 'w', 'npm run measure');
      await S('mark', 'w', 'git diff --exit-code');
    },
  },

  {
    ch: 'What I would do',
    cap: '1. Read 100% coverage as "every line ran", not "tested"',
    say: 'What would I do? One. Keep the coverage gate, but read a hundred percent as every line ran. Not as tested.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>What I would do</h1><ul id="todo"><li><b>1</b>read 100% coverage as "every line ran"<span>not as "tested"</span></li></ul>');
    },
  },
  {
    cap: '2. Run Stryker on one module that matters, and read the survivors',
    say: 'Two. Run Stryker on one module that matters, and read the survivors. Each one is a change your tests would let through.',
    act: (S) => S('append', '#todo', '<li><b>2</b>Stryker on one module that matters<span>read every survivor</span></li>'),
  },
  {
    cap: '3. Assert the exact value, on both sides of each boundary',
    say: 'Three. Assert the exact value, on both sides of each boundary. Four oh seven, four oh eight, and four oh nine. Not just four oh eight.',
    act: (S) => S('append', '#todo', '<li><b>3</b>exact values at each boundary<span>407, 408 and 409, not just 408</span></li>'),
  },
  {
    cap: '4. Check the error message · no try/catch around the call under test',
    say: 'Four. Check the error message, not just that something threw. And never wrap the call under test in a try catch.',
    act: (S) => S('append', '#todo', '<li><b>4</b>check the error message<span>no try/catch around the call under test</span></li>'),
  },
  {
    cap: '5. Treat toBeDefined() and type-only checks as a smell',
    say: 'Five. Treat to be defined, and type only checks, as a smell. Here, they let most mutants through.',
    act: (S) => S('append', '#todo', `<li><b>5</b>toBeDefined() and typeof are a smell<span>${ro.mutation.survived} and ${tc.mutation.survived} of ${ALL.length} survived</span></li>`),
  },
  {
    cap: 'Chapter 2: the same check, on tests an AI agent wrote',
    say: 'Chapter two runs the same check, on a suite that an AI agent wrote for itself. It is linked in the description.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>Chapter 2</h1><h2>the same check, on a suite an AI agent wrote for itself</h2><p class="mono">garyparker.dev/blog/mutation-testing-ai-generated-tests</p>');
    },
  },
];

const END_SECONDS = 10;
const END_SAY = 'The module, the three suites, every result, and the write-up are linked in the description.';

test('record the walkthrough', async ({ browser }, testInfo) => {
  const says = [...steps.map((s) => s.say), END_SAY];
  let lines = says.map(speech);
  if (NARRATE_CHECK && !FAST) {
    const tsv = path.join(outDir, 'narration-pre.tsv');
    fs.writeFileSync(tsv, says.map((s) => `0\t${s}`).join('\n') + '\n');
    execFileSync(NARRATE_CHECK, [tsv, path.join(outDir, 'audio'), VOICE, SPEED, '4'], { stdio: 'inherit' });
    lines = says.map(speech);
  }
  if (PLAN) {
    // The same timing as an HQ recording whose actions fit inside the narration
    let t = 0.4;
    const tsv: string[] = [];
    const chapters: string[] = [];
    for (const [i, step] of steps.entries()) {
      if (step.ch) chapters.push(`${chapters.length ? `${Math.floor(t / 60)}:${String(Math.floor(t) % 60).padStart(2, '0')}` : '0:00'} ${step.ch}`);
      tsv.push(`${t.toFixed(2)}\t${step.say}`);
      t += lines[i].seconds + (steps[i + 1]?.ch || i === steps.length - 1 ? GAP_OUT : GAP_IN) / 1000;
    }
    tsv.push(`${t.toFixed(2)}\t${END_SAY}`);
    fs.writeFileSync(path.join(outDir, 'narration.tsv'), tsv.join('\n') + '\n');
    fs.writeFileSync(path.join(outDir, 'chapters.txt'), chapters.join('\n') + '\n');
    console.log(`predicted ${(t + END_SECONDS).toFixed(1)} s\n${chapters.join('\n')}`);
    return;
  }
  const viewport = testInfo.project.use.viewport!;
  const context = await browser.newContext(HQ
    ? { viewport, deviceScaleFactor: 2 }
    : { viewport, recordVideo: { dir: testInfo.outputDir, size: viewport } });
  const page: Page = await context.newPage();
  const frames: { t: number; file: string }[] = [];
  const frameDir = path.join(outDir, 'hq-frames');
  let cdp: Awaited<ReturnType<typeof context.newCDPSession>> | undefined;
  if (HQ && !FAST) {
    fs.rmSync(frameDir, { recursive: true, force: true });
    fs.mkdirSync(frameDir, { recursive: true });
    cdp = await context.newCDPSession(page);
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      const file = path.join(frameDir, `${String(frames.length).padStart(6, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      frames.push({ t: metadata.timestamp! * 1000, file });
      cdp!.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
  }
  await page.goto('file://' + path.join(here, 'stage.html'));
  await page.evaluate(() => document.fonts.ready);
  const S: Stage = (fn, ...args) => page.evaluate(([f, a]) => (window as any).S[f as string](...(a as unknown[])), [fn, args] as const);

  if (cdp) await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: viewport.width, maxHeight: viewport.height, everyNthFrame: 1 });
  const start = Date.now();
  const at = () => (Date.now() - start) / 1000;
  const cues: { at: number; wav: string; say: string }[] = [];
  const chapters: string[] = [];
  let chapter = 0;
  // A system sleep freezes the take but not the clock, which leaves a silent gap in the video: fail the take instead
  let tick = Date.now();
  let stalled = 0;
  const watch = setInterval(() => { stalled = Math.max(stalled, Date.now() - tick); tick = Date.now(); }, 250).unref();
  const noStall = (where: string) => {
    if (stalled > 10000) throw new Error(`the take stalled ${(stalled / 1000).toFixed(1)} s at ${where} (system sleep?): record again`);
  };
  if (FAST) {
    fs.rmSync(path.join(outDir, 'frames'), { recursive: true, force: true });
    fs.mkdirSync(path.join(outDir, 'frames'), { recursive: true });
  }
  await page.waitForTimeout(400);
  for (const [i, step] of steps.entries()) {
    if (step.ch) {
      await S('chapter', ++chapter, step.ch);
      const t = Math.floor(at());
      chapters.push(`${chapter === 1 ? '0:00' : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`} ${step.ch}`);
    }
    const began = Date.now();
    cues.push({ at: at(), wav: lines[i].wav, say: step.say });
    await S('caption', step.cap);
    await S('fresh');
    await step.act?.(S, page);
    const gap = HQ ? (steps[i + 1]?.ch || i === steps.length - 1 ? GAP_OUT : GAP_IN) : GAP;
    await page.waitForTimeout(Math.max(HOLD, lines[i].seconds * 1000 + gap - (Date.now() - began)));
    noStall(`step ${i + 1}`);
    if (FAST) {
      await page.waitForTimeout(1000);
      await page.screenshot({ path: path.join(outDir, 'frames', `${String(i + 1).padStart(2, '0')}.png`) });
    }
  }
  await S('end', [
    ['write-up', 'garyparker.dev/blog/\ncoverage-vs-mutation-score'],
    ['source', 'github.com/qa-gary-parker/\npoc-coverage-vs-mutation-score'],
  ], `100% coverage in all 3 suites · mutation scores ${SUITES.map((s) => pctTxt(SUM.suites[s].mutation.score)).join(', ')}`);
  cues.push({ at: at(), wav: lines[steps.length].wav, say: END_SAY });
  if (FAST) {
    await page.screenshot({ path: path.join(outDir, 'frames', 'end.png') });
    await context.close();
    return;
  }
  await page.waitForTimeout(END_SECONDS * 1000);
  noStall('the end card');
  clearInterval(watch);
  const length = at();

  const webm = path.join(outDir, 'walkthrough.webm');
  let videoIn: string[];
  if (HQ) {
    await cdp!.send('Page.stopScreencast');
    await context.close();
    // Frames arrive only when the page changes: hold each until the next one.
    const list = frames.map((f, i) => {
      const end = i + 1 < frames.length ? frames[i + 1].t : start + length * 1000;
      return `file '${f.file}'\nduration ${(Math.max(1, end - Math.max(f.t, start)) / 1000).toFixed(4)}`;
    });
    const concat = path.join(frameDir, 'list.txt');
    fs.writeFileSync(concat, list.join('\n') + `\nfile '${frames[frames.length - 1].file}'\n`);
    const firstAt = Math.max(0, (frames[0].t - start) / 1000);
    videoIn = ['-f', 'concat', '-safe', '0', '-i', concat];
    if (firstAt > 0.01) videoIn = ['-itsoffset', firstAt.toFixed(3), ...videoIn];
  } else {
    const video = page.video()!;
    await context.close();
    await video.saveAs(webm);
    videoIn = ['-i', webm];
  }
  fs.writeFileSync(path.join(outDir, 'chapters.txt'), chapters.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'narration.tsv'), cues.map((c) => `${c.at.toFixed(2)}\t${c.say}`).join('\n') + '\n');

  const inputs = cues.flatMap((c) => ['-i', c.wav]);
  const delays = cues.map((c, i) => `[${i + 1}:a]adelay=${Math.round(c.at * 1000)}:all=1[a${i}]`).join(';');
  const mix = cues.map((_, i) => `[a${i}]`).join('');
  // HQ voice chain: rumble cut, less boxiness, presence, de-ess, gentle compression, faint room tone, -14 LUFS (YouTube)
  const voice = HQ
    ? 'highpass=f=80,equalizer=f=300:t=q:w=1:g=-2,equalizer=f=3500:t=q:w=1.2:g=2.5,deesser=i=0.4,acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=2'
    : 'anull';
  const room = HQ ? `;anoisesrc=colour=brown:amplitude=0.0035:sample_rate=48000:duration=${length.toFixed(3)},lowpass=f=3000[room]` : '';
  const voiceMix = `${mix}amix=inputs=${cues.length}:normalize=0:duration=longest,apad,${voice}`;
  const audio = HQ
    ? `${delays}${room};${voiceMix}[v];[v][room]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1:LRA=11[aout]`
    : `${delays};${voiceMix},loudnorm=I=-16:TP=-1.5:LRA=11[aout]`;
  const video = HQ ? ['-vf', 'fps=30', '-c:v', 'libx264', '-crf', '14', '-preset', 'slow', '-tune', 'stillimage'] : ['-c:v', 'libx264', '-crf', '20', '-preset', 'medium'];
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...videoIn, ...inputs,
    '-filter_complex', audio,
    '-map', '0:v', '-map', '[aout]', ...video, '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-t', length.toFixed(3), '-movflags', '+faststart', path.join(outDir, 'walkthrough.mp4')]);
  if (HQ) {
    const LIMIT = 'alimiter=limit=0.5:attack=3:release=60:level=false';
    // Loudness passes: measure the mix, then apply linear gain to -14 LUFS / -1 dBTP.
    // One pass can leave the AAC true peak above -0.9 dBFS; a second pass brings it under.
    const mp4 = path.join(outDir, 'walkthrough.mp4');
    const tmp = path.join(outDir, 'walkthrough.pre-loudnorm.mp4');
    for (let pass = 0; pass < 2; pass++) {
      fs.renameSync(mp4, tmp);
      const err = spawnSync('ffmpeg', ['-hide_banner', '-i', tmp, '-af', `${LIMIT},loudnorm=I=-14:TP=-1:LRA=11:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
      const m = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
      execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', tmp, '-c:v', 'copy', '-af',
        `${LIMIT},loudnorm=I=-14:TP=-1:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`,
        '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', mp4]);
      fs.rmSync(tmp);
    }
  }
  console.log(`walkthrough.mp4 ${length.toFixed(1)} s, ${cues.length} lines, ${lines.reduce((a, l) => a + l.seconds, 0).toFixed(1)} s of speech`);
  console.log(chapters.join('\n'));
});
