/**
 * Injectable clocks and a trailing-edge debounce.
 *
 * Engine code must never read wall-clock time directly; it takes a
 * {@link Clock} so tests can drive time deterministically with
 * {@link FakeClock}. The watchdog's 3 s exit debounce is built on
 * {@link debounce} + this module's {@link EXIT_DEBOUNCE_MS}.
 */

/** The 3-second exit debounce: wait for game processes to flush
 * SavedVariables before `extract()` runs. */
export const EXIT_DEBOUNCE_MS = 3000;

/** Default poll interval for the watchdog and supervisor event loops. */
export const DEFAULT_POLL_INTERVAL_MS = 1000;

/** Clamp a delay to a non-negative value accepted by timer APIs. */
function clampDelay(ms: number): number {
  return Math.max(0, ms);
}

export interface Clock {
  /** Current time in milliseconds since the Unix epoch. */
  now(): number;
  /** Schedule `callback` after `ms`; returns an opaque handle. */
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** Resolve after `ms` on this clock. */
  sleep(ms: number): Promise<void>;
}

/** Clock backed by the real event loop. */
export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }

  setTimeout(callback: () => void, ms: number): unknown {
    return setTimeout(callback, clampDelay(ms));
  }

  clearTimeout(handle: unknown): void {
    clearTimeout(handle as NodeJS.Timeout);
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolvePromise) => {
      this.setTimeout(resolvePromise, clampDelay(ms));
    });
  }
}

interface FakeTimer {
  id: number;
  due: number;
  sequence: number;
  callback: () => void;
}

/**
 * Deterministic clock for tests. Time only moves when {@link advance}
 * is called; timers due within the advanced window fire in
 * due-time (then insertion) order, with `now()` reflecting each
 * timer's due time while its callback runs. Timers scheduled by a
 * callback that fall inside the same window also fire.
 */
export class FakeClock implements Clock {
  private currentTime: number;
  private nextId = 1;
  private sequence = 0;
  private readonly timers = new Map<number, FakeTimer>();

  constructor(start = 0) {
    this.currentTime = start;
  }

  now(): number {
    return this.currentTime;
  }

  setTimeout(callback: () => void, ms: number): number {
    const id = this.nextId++;
    this.timers.set(id, {
      id,
      due: this.currentTime + clampDelay(ms),
      sequence: this.sequence++,
      callback,
    });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") {
      this.timers.delete(handle);
    }
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolvePromise) => {
      this.setTimeout(resolvePromise, clampDelay(ms));
    });
  }

  /** Number of timers still scheduled. */
  get pendingCount(): number {
    return this.timers.size;
  }

  advance(ms: number): void {
    if (ms < 0) {
      throw new RangeError("FakeClock.advance requires a non-negative duration");
    }
    const target = this.currentTime + ms;
    for (;;) {
      let next: FakeTimer | undefined;
      for (const timer of this.timers.values()) {
        if (timer.due > target) continue;
        if (
          next === undefined ||
          timer.due < next.due ||
          (timer.due === next.due && timer.sequence < next.sequence)
        ) {
          next = timer;
        }
      }
      if (next === undefined) break;
      this.timers.delete(next.id);
      this.currentTime = next.due;
      next.callback();
    }
    this.currentTime = target;
  }
}

export type DebouncedFunction<Args extends unknown[]> = ((
  ...args: Args
) => void) & {
  /** Drop any pending invocation. */
  cancel(): void;
  /** Invoke immediately with the latest args, if any are pending. */
  flush(): Promise<void>;
  /** Whether an invocation is currently scheduled. */
  pending(): boolean;
};

/**
 * Trailing-edge debounce: repeated calls reset the timer, and `fn`
 * runs once, with the latest arguments, `waitMs` after the last call.
 * `clock` defaults to a {@link SystemClock}.
 *
 * The timer path is fire-and-forget: a rejection from `fn` invoked by
 * the timer (not by {@link DebouncedFunction.flush}) is routed to
 * `onError` when one is supplied, and swallowed otherwise — it never
 * becomes an unhandled rejection. Callers whose `fn` can fail must
 * supply `onError` (or drive the work through `flush()`, which
 * rejects to its awaiter). `onError` itself is guarded: a throwing
 * handler is swallowed so it cannot escape a timer callback.
 */
export function debounce<Args extends unknown[]>(
  fn: (...args: Args) => void | Promise<void>,
  waitMs: number,
  clock: Clock = new SystemClock(),
  onError?: (error: unknown) => void,
): DebouncedFunction<Args> {
  const wait = clampDelay(waitMs);
  let handle: unknown;
  let lastArgs: Args | undefined;
  let scheduled = false;

  const invoke = async (): Promise<void> => {
    scheduled = false;
    handle = undefined;
    const args = lastArgs;
    lastArgs = undefined;
    if (args !== undefined) {
      await fn(...args);
    }
  };

  const invokeFromTimer = (): void => {
    invoke().catch((error: unknown) => {
      if (onError === undefined) return;
      try {
        onError(error);
      } catch {
        // A faulty error handler must never escape a timer callback.
      }
    });
  };

  const debounced = (...args: Args): void => {
    lastArgs = args;
    if (scheduled) {
      clock.clearTimeout(handle);
    }
    scheduled = true;
    handle = clock.setTimeout(invokeFromTimer, wait);
  };

  debounced.cancel = (): void => {
    if (scheduled) {
      clock.clearTimeout(handle);
    }
    scheduled = false;
    handle = undefined;
    lastArgs = undefined;
  };

  debounced.flush = async (): Promise<void> => {
    if (!scheduled) return;
    clock.clearTimeout(handle);
    await invoke();
  };

  debounced.pending = (): boolean => scheduled;

  return debounced;
}
