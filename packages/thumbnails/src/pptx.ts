// The pictures a .pptx export needs, drawn in headless Chromium: a carried slide as it
// shows, and the backdrop alone (the slide's frame hidden, so only what the deck draws
// behind every slide is left); and where each layout part of a slide sits (the layouts
// centre their column, so that depends on the slide's text). The pptx package asks for
// them through its renderer seam and never launches a browser itself.
//
// The seam's shape is spelled out here rather than imported: the pptx package builds on
// the dev server, which sits above this package, so this one must not depend on it.

import { hasChromium, injectFlag, renderDeckSlides, type CaptureOptions } from "./capture";
import type { DriverPage } from "./cdp";
import { PPTX_CLOCK } from "./clock";

/** One slide's pictures to draw, by its 0-based index in the deck. */
export interface RenderRequest {
  index: number;
  slide: boolean;
  backdrop: boolean;
  /** Measure the places of the slide's layout parts. */
  parts?: boolean;
}

/** What was drawn for a slide: PNGs, and each layout part's top and height in canvas pixels. */
export interface Rendered {
  slide?: Uint8Array;
  backdrop?: Uint8Array;
  parts?: Record<string, { y: number; h: number }>;
}

/** A slide shown in the browser, handed to a visitor: functions run in the page (each one
 *  self-contained, it is sent as source), pictures of the viewport or a part of it at the
 *  device scale (2), and two ways to wait: real time, or the page's own frozen clock. */
export interface SlidePage {
  evaluate<A, R>(fn: (arg: A) => R, arg?: A): Promise<Awaited<R>>;
  /** A PNG; `clip` in CSS pixels of the 1280x720 viewport, `transparent` leaves out the ground. */
  screenshot(opts?: { clip?: { x: number; y: number; width: number; height: number }; transparent?: boolean }): Promise<Uint8Array>;
  wait(ms: number): Promise<void>;
  advance(ms: number): Promise<void>;
}

/** Draws slides of a deck as 1280x720 PNGs. */
export interface SlideRenderer {
  render(requests: readonly RenderRequest[]): Promise<Map<number, Rendered>>;
  /** How many slides the deck shows. */
  count(): Promise<number>;
  /** Show each slide in turn, once it is ready, and hand it to `fn`; one browser per call.
   *  `html` draws another build of the deck instead (one marked for tracing). */
  visit?(indices: readonly number[], fn: (index: number, page: SlidePage) => Promise<void>, opts?: { html?: string }): Promise<void>;
}

/** A slide's final state, reached on the frozen clock before it is drawn: its finite
 *  animations brought to their end, then its layout and words the same over five steps of
 *  the clock (100 ms each, so a JS-driven tween or a line a timer reveals later is waited
 *  for too), then its SVG laid out at the final scale. A fixed time is not enough: a staged
 *  entrance runs as long as the slide wants. Bounded, so a slide that never stops moving
 *  is drawn as it is after ten seconds of its clock. */
const STEP_MS = 100;
const STABLE_STEPS = 5;
const MAX_STEPS = 100;

async function finalState(page: DriverPage): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  let last = "";
  let same = 0;
  for (let t = 0; t < MAX_STEPS && same < STABLE_STEPS; t++) {
    await page.evaluate(finishAnimations);
    await page.advance(STEP_MS);
    await page.evaluate(finishAnimations);
    const sig = await page.evaluate(frameSignature);
    same = sig === last ? same + 1 : 0;
    last = sig;
  }
  if (await page.evaluate(relayoutSvg)) await page.advance(32);
}

/** Bring every finite animation the browser runs itself to its end; an endless one (a
 *  backdrop's drift) stays where the clock has it. Runs in the page. */
function finishAnimations(): number {
  let n = 0;
  for (const a of document.getAnimations()) {
    if (a.playState === "finished" || a.playState === "idle") continue;
    const end = a.effect?.getComputedTiming().endTime;
    if (typeof end !== "number" || !Number.isFinite(end)) continue;
    try {
      a.finish();
      n++;
    } catch {
      // one that cannot be finished (no effect) is left as it is
    }
  }
  return n;
}

/** The slide frame's words and where its boxes sit, to see it has stopped moving. Runs in
 *  the page. */
function frameSignature(): string {
  const frame = document.querySelector("[data-capture-stage]")?.lastElementChild;
  if (!frame) return "";
  const parts: string[] = [(frame as HTMLElement).innerText];
  for (const el of frame.querySelectorAll("*")) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    parts.push(`${Math.round(r.x * 10)},${Math.round(r.y * 10)},${Math.round(r.width * 10)},${Math.round(r.height * 10)},${cs.opacity},${cs.transform},${cs.visibility}`);
  }
  return parts.join("|");
}

/** Lay out each SVG of the slide anew: a transform the slide enters with leaves SVG text
 *  sized for the scale of its last layout during the entry, which differs from run to run.
 *  Taking an SVG out of the layout restarts the CSS animations in it, so those are brought
 *  to their end again before the layout that puts it back. Runs in the page. */
function relayoutSvg(): number {
  const frame = document.querySelector("[data-capture-stage]")?.lastElementChild;
  if (!frame) return 0;
  const roots = Array.from(frame.querySelectorAll("svg")).filter((s) => !s.parentElement?.closest("svg"));
  if (!roots.length) return 0;
  const prev = roots.map((svg) => [svg.style.getPropertyValue("display"), svg.style.getPropertyPriority("display")] as const);
  for (const svg of roots) svg.style.setProperty("display", "none", "important");
  frame.getBoundingClientRect();
  roots.forEach((svg, i) => {
    const [value, prio] = prev[i]!;
    if (value) svg.style.setProperty("display", value, prio);
    else svg.style.removeProperty("display");
  });
  // Reading the animations brings the style up to date (the restarted ones exist from
  // then on) without laying out; the layout comes after they are at their end.
  for (const a of document.getAnimations()) {
    if (a.playState === "finished" || a.playState === "idle") continue;
    const end = a.effect?.getComputedTiming().endTime;
    if (typeof end !== "number" || !Number.isFinite(end)) continue;
    try {
      a.finish();
    } catch {
      // left as it is
    }
  }
  frame.getBoundingClientRect();
  return roots.length;
}

/** How long the clock runs on after a slide is ready before a visitor gets it: the visitor
 *  brings the slide to its final state itself. */
const VISIT_SETTLE_MS = 1500;

/** The handle a visitor gets on a driver page. */
function slidePage(page: DriverPage): SlidePage {
  return {
    evaluate: (fn, arg) => page.evaluate(fn, arg),
    screenshot: (o = {}) => page.screenshot({ type: "png", ...(o.clip ? { clip: o.clip } : {}), ...(o.transparent ? { omitBackground: true } : {}) }),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    advance: (ms) => page.advance(ms),
  };
}

/** The global that makes the layouts mark their parts (`data-lst-part`), as in Edit mode. */
const EDIT_MARKS = "__lstEditMarks";

/** A renderer over a built deck, or null when no Chromium is available. `html` is called
 *  only when a picture is wanted, so a deck that needs none is never built. */
export function chromiumRenderer(html: () => Promise<string>, opts: CaptureOptions & { scale?: number; onSlide?(index: number, total: number): void } = {}): SlideRenderer | null {
  if (!hasChromium(opts)) return null;
  // The deck is built once, however many times it is drawn.
  let built: Promise<string> | null = null;
  const deck = () => (built ??= html());
  // Every page this renderer draws runs on a frozen clock, so the same deck gives the same
  // pictures (a backdrop that drifts with time draws the same frame every run).
  // A slide drawn here is first brought to its final state (finalState), so no fixed settle.
  const frozen = { ...opts, clock: PPTX_CLOCK, settleMs: 0 };
  return {
    async count(): Promise<number> {
      const { count } = await renderDeckSlides(await deck(), { ...frozen, width: 1280, height: 720, scale: 1, indices: [] }, async () => {});
      return count;
    },
    async render(all: readonly RenderRequest[]): Promise<Map<number, Rendered>> {
      const out = new Map<number, Rendered>();
      const measure = all.filter((r) => r.parts).map((r) => r.index);
      if (measure.length) {
        // The parts are measured on the deck drawn with its parts marked, at 1280x720.
        await renderDeckSlides(injectFlag(await deck(), EDIT_MARKS, true), { ...frozen, width: 1280, height: 720, scale: 1, indices: measure }, async (index, page) => {
          await finalState(page);
          const parts = await page.evaluate(() => {
            const frame = document.querySelector("[data-capture-stage]")?.lastElementChild;
            const box = frame?.getBoundingClientRect();
            const got: Record<string, { y: number; h: number }> = {};
            if (!frame || !box || !box.height) return got;
            const k = 720 / box.height;
            for (const el of frame.querySelectorAll("[data-lst-part]")) {
              const name = el.getAttribute("data-lst-part");
              const r = el.getBoundingClientRect();
              if (name && !(name in got) && r.height > 0) got[name] = { y: Math.round((r.y - box.y) * k * 10) / 10, h: Math.round(r.height * k * 10) / 10 };
            }
            return got;
          });
          out.set(index, { parts });
        });
      }
      const requests = all.filter((r) => r.slide || r.backdrop);
      if (!requests.length) return out;
      const byIndex = new Map(requests.map((r) => [r.index, r]));
      await renderDeckSlides(
        await deck(),
        { ...frozen, width: 1280, height: 720, scale: opts.scale ?? 2, indices: [...byIndex.keys()] },
        async (index, page) => {
          await finalState(page);
          const want = byIndex.get(index)!;
          const got: Rendered = { ...out.get(index) };
          if (want.slide) got.slide = await page.screenshot({ type: "png" });
          if (want.backdrop) {
            // The capture stage holds the backdrop first and the slide's frame last. A field
            // the backdrop fills per slide (a slide number) is left out: the file draws its own.
            await page.evaluate(() => {
              const stage = document.querySelector("[data-capture-stage]");
              const frame = stage?.lastElementChild as HTMLElement | null | undefined;
              if (frame && stage!.children.length > 1) frame.style.visibility = "hidden";
              for (const f of stage?.querySelectorAll<HTMLElement>("[data-lst-field]") ?? []) f.style.visibility = "hidden";
            });
            got.backdrop = await page.screenshot({ type: "png" });
            await page.evaluate(() => {
              const stage = document.querySelector("[data-capture-stage]");
              const frame = stage?.lastElementChild as HTMLElement | null | undefined;
              if (frame) frame.style.visibility = "";
              for (const f of stage?.querySelectorAll<HTMLElement>("[data-lst-field]") ?? []) f.style.visibility = "";
            });
          }
          out.set(index, got);
        },
      );
      return out;
    },
    async visit(indices, fn, o = {}): Promise<void> {
      if (!indices.length) return;
      await renderDeckSlides(o.html ?? (await deck()), { ...frozen, settleMs: VISIT_SETTLE_MS, width: 1280, height: 720, scale: 2, indices: [...indices] }, (index, page) => fn(index, slidePage(page)));
    },
  };
}