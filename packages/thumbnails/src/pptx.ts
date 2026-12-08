// The pictures a .pptx export needs, drawn in headless Chromium: a carried slide as it
// shows, and the backdrop alone (the slide's frame hidden, so only what the deck draws
// behind every slide is left); and where each layout part of a slide sits (the layouts
// centre their column, so that depends on the slide's text). The pptx package asks for
// them through its renderer seam and never launches a browser itself.
//
// The seam's shape is spelled out here rather than imported: the pptx package builds on
// the dev server, which sits above this package, so this one must not depend on it.

import { hasChromium, injectFlag, renderDeckSlides, type CaptureOptions } from "./capture";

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

/** Draws slides of a deck as 1280x720 PNGs. */
export interface SlideRenderer {
  render(requests: readonly RenderRequest[]): Promise<Map<number, Rendered>>;
  /** How many slides the deck shows. */
  count(): Promise<number>;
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
  return {
    async count(): Promise<number> {
      const { count } = await renderDeckSlides(await deck(), { ...opts, width: 1280, height: 720, scale: 1, indices: [] }, async () => {});
      return count;
    },
    async render(all: readonly RenderRequest[]): Promise<Map<number, Rendered>> {
      const out = new Map<number, Rendered>();
      const measure = all.filter((r) => r.parts).map((r) => r.index);
      if (measure.length) {
        // The parts are measured on the deck drawn with its parts marked, at 1280x720.
        await renderDeckSlides(injectFlag(await deck(), EDIT_MARKS, true), { ...opts, width: 1280, height: 720, scale: 1, indices: measure }, async (index, page) => {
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
        { ...opts, width: 1280, height: 720, scale: opts.scale ?? 2, indices: [...byIndex.keys()] },
        async (index, page) => {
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
  };
}
