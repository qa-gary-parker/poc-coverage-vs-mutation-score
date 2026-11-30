const suite = process.env.SUITE;
if (!suite) throw new Error('set SUITE=runs-only|type-checks|exact-values');

export default {
  testRunner: 'vitest',
  mutate: ['src/**/*.ts'],
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'json', 'html'],
  jsonReporter: { fileName: `reports/${suite}/mutation.json` },
  htmlReporter: { fileName: `reports/${suite}/mutation.html` },
};
