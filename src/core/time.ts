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
    return setTimeout(callback, Math.max(0, ms));
  }

  clearTimeout(handle: unknown): void {
    clearTimeout(handle as NodeJS.Timeout);
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolvePromise) => {
      this.setTimeout(resolvePromise, Math.max(0, ms));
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
      due: this.currentTime + Math.max(0, ms),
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
      this.setTimeout(resolvePromise, Math.max(0, ms));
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
 */
export function debounce<Args extends unknown[]>(
  fn: (...args: Args) => void | Promise<void>,
  waitMs: number,
  clock: Clock = new SystemClock(),
): DebouncedFunction<Args> {
  const wait = Math.max(0, waitMs);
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

  const debounced = (...args: Args): void => {
    lastArgs = args;
    if (scheduled) {
      clock.clearTimeout(handle);
    }
    scheduled = true;
    handle = clock.setTimeout(() => {
      void invoke();
    }, wait);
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
