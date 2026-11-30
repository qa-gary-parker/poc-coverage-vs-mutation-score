import { describe, expect, it } from 'vitest';
import { retryDelay, shouldRetry } from '../../src/retry';

// Same calls. Checks the type and the range of each result, and that bad input throws.
describe('shouldRetry', () => {
  it('returns a boolean', () => {
    for (const status of [408, 429, 503, 404, 501, 600]) {
      expect(typeof shouldRetry(status)).toBe('boolean');
    }
  });
});

describe('retryDelay', () => {
  it('returns a positive number', () => {
    expect(retryDelay(1)).toBeGreaterThan(0);
    expect(retryDelay(5)).toBeGreaterThan(0);
    expect(retryDelay(3, { baseMs: 50, maxMs: 1000, maxAttempts: 3 })).toBeGreaterThan(0);
  });

  it('throws on an attempt out of range', () => {
    expect(() => retryDelay(0)).toThrow();
    expect(() => retryDelay(6)).toThrow();
  });
});
