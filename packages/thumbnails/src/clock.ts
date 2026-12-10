// A frozen clock for a page whose pictures must come out the same on every run: `Date`,
// `performance.now`, animation frames and timers follow a clock of the page's own that moves
// only when the driver advances it, and `Math.random` and `crypto.getRandomValues` draw from
// a seeded generator. A deck that animates by the clock (a 3D backdrop that drifts, a clock
// on its wall, particles placed at random) then draws the same frame at the same moment.
//
// Chromium's own virtual time pauses timers and the clock too, but the number of animation
// frames it runs for a budget still follows real scheduling, so a scene stepped per frame did
// not come out the same twice. This clock steps frames itself, at 16 ms each.
//
// Each frame of the clock lets the page's microtasks and queued tasks run and waits for one
// real frame (layout, resize and intersection observers, paint), as a browser's frame would;
// a deck whose script awaits a promise or a framework render between frames moves on as it
// does on screen. Animations the browser runs itself (CSS and Web Animations) follow the clock
// too: each frame sets them to its time.

/** The clock's start and the random seed. */
export interface FrozenClock {
  /** What `Date.now()` gives before the clock is first advanced. */
  epochMs: number;
  /** The seed of `Math.random` and `crypto.getRandomValues`. */
  seed: number;
}

/** The clock and seed the PPTX export draws with: a fixed moment, so the file is the same
 *  whenever it is written. */
export const PPTX_CLOCK: FrozenClock = { epochMs: Date.UTC(2026, 0, 1, 9, 0, 0), seed: 0x5eed };

/** The global the clock's handle lives under in the page. */
export const CLOCK_GLOBAL = "__lstClock";

/** Install the clock in the page. Runs in the page before any of its scripts; it closes
 *  over nothing, since it is sent as source. */
export function installClock(arg: { epochMs: number; seed: number; global: string }): void {
  const w = window as unknown as Record<string, unknown>;
  if (w[arg.global]) return;
  // mulberry32: small, fast, and the same sequence for the same seed everywhere.
  let s = arg.seed >>> 0;
  const rand = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Math.random = rand;
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const real = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = (<T extends ArrayBufferView | null>(a: T): T => {
      if (!a) return real(a as never) as T;
      const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      for (let i = 0; i < b.length; i++) b[i] = (rand() * 256) | 0;
      return a;
    }) as typeof crypto.getRandomValues;
  }
  let now = 0;
  const RealDate = Date;
  class FrozenDate extends RealDate {
    constructor(...a: unknown[]) {
      if (a.length === 0) super(arg.epochMs + now);
      else super(...(a as [number]));
    }
    static now(): number {
      return arg.epochMs + now;
    }
  }
  w.Date = FrozenDate;
  performance.now = () => now;
  type Timer = { id: number; at: number; fn: (...x: unknown[]) => void; args: unknown[]; every: number };
  const timers = new Map<number, Timer>();
  const frames = new Map<number, FrameRequestCallback>();
  let next = 1;
  w.setTimeout = (fn: unknown, ms?: number, ...args: unknown[]) => {
    const id = next++;
    if (typeof fn === "function") timers.set(id, { id, at: now + Math.max(0, Number(ms) || 0), fn: fn as Timer["fn"], args, every: -1 });
    return id;
  };
  w.setInterval = (fn: unknown, ms?: number, ...args: unknown[]) => {
    const id = next++;
    const every = Math.max(1, Number(ms) || 0);
    if (typeof fn === "function") timers.set(id, { id, at: now + every, fn: fn as Timer["fn"], args, every });
    return id;
  };
  w.clearTimeout = (id: number) => void timers.delete(id);
  w.clearInterval = (id: number) => void timers.delete(id);
  // The page's own frames and a way to yield to its tasks, kept from before the clock.
  const realFrame = window.requestAnimationFrame.bind(window);
  const realTimeout = window.setTimeout.bind(window);
  const channel = new MessageChannel();
  const hops: Array<() => void> = [];
  channel.port1.onmessage = () => hops.shift()?.();
  w.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = next++;
    frames.set(id, cb);
    return id;
  };
  w.cancelAnimationFrame = (id: number) => void frames.delete(id);
  const report = (e: unknown) => console.error(e);
  // A task's turn: the page's microtasks drain, and the tasks it queued before (a framework's
  // scheduled render) run, in the order they were queued.
  const hop = () =>
    new Promise<void>((r) => {
      hops.push(r);
      channel.port2.postMessage(0);
    });
  // A real frame, so layout, observers and paint run once per frame of the clock too.
  const paint = () =>
    new Promise<void>((r) => {
      let done = false;
      const once = () => {
        if (!done) {
          done = true;
          r();
        }
      };
      realFrame(once);
      realTimeout(once, 50);
    });
  const runTimers = async (until: number) => {
    for (let guard = 0; guard < 100000; guard++) {
      let due: Timer | null = null;
      for (const t of timers.values()) if (t.at <= until && (!due || t.at < due.at || (t.at === due.at && t.id < due.id))) due = t;
      if (!due) return;
      if (due.at > now) now = due.at;
      if (due.every > 0) due.at += due.every;
      else timers.delete(due.id);
      try {
        due.fn(...due.args);
      } catch (e) {
        report(e);
      }
      await hop();
    }
  };
  // Animations the browser runs itself (CSS animations and transitions, Web Animations) are
  // held and set to the clock's time each frame, and finished once that time reaches their
  // end, so they are where the page's scripts expect them. Each starts at the first frame
  // that sees it. One the page pauses itself is left to the page; one it plays again starts
  // anew.
  const held = new WeakMap<Animation, { start: number; at: number }>();
  const driveAnimations = () => {
    if (typeof document === "undefined" || !document.getAnimations) return;
    for (const a of document.getAnimations()) {
      const state = a.playState;
      if (state === "finished" || state === "idle") continue;
      let h = held.get(a);
      if (state === "paused" && (!h || a.currentTime !== h.at)) continue;
      if (state === "running" || !h) {
        // It starts at this frame: the real time it ran before the frame differs per run.
        h = { start: now, at: 0 };
        held.set(a, h);
        a.pause();
      }
      const t = (now - h.start) * (a.playbackRate || 1);
      const end = a.effect?.getComputedTiming().endTime;
      try {
        if (typeof end === "number" && Number.isFinite(end) && t >= end) a.finish();
        else {
          a.currentTime = t;
          h.at = Number(a.currentTime);
        }
      } catch (e) {
        report(e);
      }
    }
  };
  const step = async (ms: number): Promise<number> => {
    const end = now + Math.max(0, ms);
    while (now < end) {
      const at = Math.min(end, now + 16);
      await runTimers(at);
      now = at;
      driveAnimations();
      const due = [...frames.values()];
      frames.clear();
      for (const cb of due) {
        try {
          cb(now);
        } catch (e) {
          report(e);
        }
      }
      await hop();
      await paint();
    }
    return now;
  };
  let queue: Promise<unknown> = Promise.resolve();
  w[arg.global] = {
    /** Move the clock on by `ms`, a frame (16 ms) at a time, as a browser would: the timers
     *  due, each followed by the page's microtasks and queued tasks, the browser's own
     *  animations set to the new time, then the animation frames asked for before the frame,
     *  the page's tasks again, and a real frame for layout and paint. Gives the clock's time. */
    advance(ms: number): Promise<number> {
      const run = queue.then(() => step(ms));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

/** The clock as a classic script to put first in a page. */
export function clockScript(clock: FrozenClock): string {
  return `(${installClock.toString()})(${JSON.stringify({ epochMs: clock.epochMs, seed: clock.seed, global: CLOCK_GLOBAL })});`;
}

/** Advance the page's clock. Runs in the page. */
export function advanceClock(arg: { ms: number; global: string }): Promise<number> | number {
  const c = (window as unknown as Record<string, { advance(ms: number): Promise<number> } | undefined>)[arg.global];
  return c ? c.advance(arg.ms) : -1;
}
