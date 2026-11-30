import { defineConfig } from 'vitest/config';

// SUITE=runs-only|type-checks|exact-values runs one suite; unset runs all three
const suite = process.env.SUITE;

export default defineConfig({
  test: {
    include: [`tests/${suite ?? '*'}/**/*.test.ts`],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text', 'json-summary'],
    },
  },
});
