import { describe, expect, it } from 'vitest';
import { retryDelay, shouldRetry } from '../../src/retry';

// Checks the exact result, at each boundary.
describe('shouldRetry', () => {
  it.each([408, 429, 500, 503, 599])('retries %i', (status) => {
    expect(shouldRetry(status)).toBe(true);
  });

  it.each([200, 404, 407, 409, 428, 430, 499, 501, 600])('does not retry %i', (status) => {
    expect(shouldRetry(status)).toBe(false);
  });
});

describe('retryDelay', () => {
  it('doubles the delay on each attempt', () => {
    expect([1, 2, 3, 4].map((attempt) => retryDelay(attempt))).toEqual([100, 200, 400, 800]);
  });

  it('caps the delay at maxMs', () => {
    expect(retryDelay(5)).toBe(1600);
    expect(retryDelay(5, { baseMs: 200, maxMs: 2000, maxAttempts: 5 })).toBe(2000);
    expect(retryDelay(3, { baseMs: 500, maxMs: 2000, maxAttempts: 3 })).toBe(2000);
  });

  it('rejects an attempt out of range, with the range in the message', () => {
    expect(() => retryDelay(0)).toThrow(new RangeError('attempt must be between 1 and 5, got 0'));
    expect(() => retryDelay(6)).toThrow(new RangeError('attempt must be between 1 and 5, got 6'));
    expect(() => retryDelay(4, { baseMs: 1, maxMs: 10, maxAttempts: 3 })).toThrow(
      new RangeError('attempt must be between 1 and 3, got 4'),
    );
  });
});
