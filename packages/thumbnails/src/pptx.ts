// The pictures a .pptx export needs, drawn in headless Chromium: a carried slide as it
// shows, and the backdrop alone (the slide's frame hidden, so only what the deck draws
// behind every slide is left). The pptx package asks for them through its renderer seam
// and never launches a browser itself.

import type { RenderRequest, Rendered, SlideRenderer } from "@liebstoeckel/pptx/cli";
import { hasChromium, renderDeckSlides, type CaptureOptions } from "./capture";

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
    async render(requests: readonly RenderRequest[]): Promise<Map<number, Rendered>> {
      const out = new Map<number, Rendered>();
      if (!requests.length) return out;
      const byIndex = new Map(requests.map((r) => [r.index, r]));
      await renderDeckSlides(
        await deck(),
        { ...opts, width: 1280, height: 720, scale: opts.scale ?? 2, indices: [...byIndex.keys()] },
        async (index, page) => {
          const want = byIndex.get(index)!;
          const got: Rendered = {};
          if (want.slide) got.slide = await page.screenshot({ type: "png" });
          if (want.backdrop) {
            // The capture stage holds the backdrop first and the slide's frame last.
            await page.evaluate(() => {
              const stage = document.querySelector("[data-capture-stage]");
              const frame = stage?.lastElementChild as HTMLElement | null | undefined;
              if (frame && stage!.children.length > 1) frame.style.visibility = "hidden";
            });
            got.backdrop = await page.screenshot({ type: "png" });
            await page.evaluate(() => {
              const frame = document.querySelector("[data-capture-stage]")?.lastElementChild as HTMLElement | null | undefined;
              if (frame) frame.style.visibility = "";
            });
          }
          out.set(index, got);
        },
      );
      return out;
    },
  };
}
