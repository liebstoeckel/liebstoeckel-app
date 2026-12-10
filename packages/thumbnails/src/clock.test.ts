// The frozen clock runs in the page from its source alone; here it runs in a scope of its own
// with a small stand-in for the page's globals, no browser.
import { describe, expect, test } from "bun:test";
import { CLOCK_GLOBAL, clockScript, PPTX_CLOCK } from "./clock";

type Page = Record<string, unknown> & { __lstClock: { advance(ms: number): Promise<number> }; Date: DateConstructor; Math: Math; performance: { now(): number } };

/** Run the clock's script against fresh globals: its own window, Math, performance and crypto. */
function page(): Page {
  const g: Record<string, unknown> = {};
  const win: Record<string, unknown> = {
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
  };
  g.window = win;
  g.Math = Object.create(Math);
  g.performance = { now: () => 0 };
  g.crypto = { getRandomValues: <T>(a: T) => a };
  const run = new Function("window", "Math", "performance", "crypto", "Date", "MessageChannel", `"use strict"; ${clockScript(PPTX_CLOCK)}`);
  run(win, g.Math, g.performance, g.crypto, Date, MessageChannel);
  return Object.assign(win, { Math: g.Math, performance: g.performance }) as Page;
}

describe("the frozen clock", () => {
  test("time, timers, frames and randomness follow the clock, the same on every run", async () => {
    const trace = async () => {
      const w = page();
      const seen: string[] = [];
      const FrozenDate = w.Date;
      seen.push(`start ${FrozenDate.now() - PPTX_CLOCK.epochMs} ${w.performance.now()}`);
      (w.setTimeout as (f: () => void, ms: number) => number)(() => seen.push(`timer ${w.performance.now()}`), 40);
      const frame = (t: number) => {
        seen.push(`frame ${t}`);
        if (t < 48) (w.requestAnimationFrame as (f: (t: number) => void) => number)(frame);
      };
      (w.requestAnimationFrame as (f: (t: number) => void) => number)(frame);
      const end = await w.__lstClock.advance(64);
      seen.push(`end ${end} ${new FrozenDate().getTime() - PPTX_CLOCK.epochMs}`);
      seen.push(`random ${[w.Math.random(), w.Math.random()].map((r) => r.toFixed(6)).join(" ")}`);
      return seen;
    };
    const a = await trace();
    expect(a).toEqual(["start 0 0", "frame 16", "frame 32", "timer 40", "frame 48", "end 64 64", "random 0.710032 0.286337"]);
    expect(await trace()).toEqual(a);
  });

  test("the script stands on its own and names its global", () => {
    expect(clockScript(PPTX_CLOCK)).toContain(JSON.stringify(CLOCK_GLOBAL));
    expect(() => new Function(clockScript(PPTX_CLOCK))).not.toThrow();
  });
});
