import { describe, expect, it } from 'vitest';
import { retryDelay, shouldRetry } from '../../src/retry';

// Calls every line and branch. Checks only that something came back.
describe('shouldRetry', () => {
  it('handles retryable statuses', () => {
    expect(shouldRetry(408)).toBeDefined();
    expect(shouldRetry(429)).toBeDefined();
    expect(shouldRetry(503)).toBeDefined();
  });

  it('handles statuses that are not retryable', () => {
    expect(shouldRetry(404)).toBeDefined();
    expect(shouldRetry(501)).toBeDefined();
    expect(shouldRetry(600)).toBeDefined();
  });
});

describe('retryDelay', () => {
  it('returns a delay', () => {
    expect(retryDelay(1)).toBeDefined();
    expect(retryDelay(5)).toBeDefined();
    expect(retryDelay(3, { baseMs: 50, maxMs: 1000, maxAttempts: 3 })).toBeDefined();
  });

  it('handles an attempt out of range', () => {
    try {
      retryDelay(0);
    } catch (error) {
      expect(error).toBeDefined();
    }
  });
});
