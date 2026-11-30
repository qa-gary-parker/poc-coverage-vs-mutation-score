export interface RetryOptions {
  baseMs: number;
  maxMs: number;
  maxAttempts: number;
}

export const DEFAULTS: RetryOptions = { baseMs: 100, maxMs: 2000, maxAttempts: 5 };

// 408 and 429 are worth another try; so is a 5xx, except 501 (the server will never support the request)
export function shouldRetry(status: number): boolean {
  if (status === 408 || status === 429) return true;
  return status >= 500 && status < 600 && status !== 501;
}

// Exponential backoff: baseMs, 2 x baseMs, 4 x baseMs ... capped at maxMs
export function retryDelay(attempt: number, options: RetryOptions = DEFAULTS): number {
  if (attempt < 1 || attempt > options.maxAttempts) {
    throw new RangeError(`attempt must be between 1 and ${options.maxAttempts}, got ${attempt}`);
  }
  return Math.min(options.baseMs * 2 ** (attempt - 1), options.maxMs);
}
