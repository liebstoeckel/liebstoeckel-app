// The walk reads a slide once it has ended up where it stays. Laying its SVG out anew at the
// end (so SVG text is sized for the final scale) restarts the CSS animations inside the SVG;
// an arrow drawn in or a card popping up must still be at its end when the walk reads it, not
// back at its first frame.
import { describe, expect, test } from "bun:test";
import { finalState } from "@liebstoeckel/pptx/walk";
import { chromiumRenderer, type SlidePage } from "@liebstoeckel/thumbnails/cli";
import { hasChromium } from "@liebstoeckel/thumbnails";

/** One slide in a capture stage: a card in an SVG pops up at 2.5 s, a line in another SVG is
 *  drawn in from 1 s, and a line of text comes in at 3 s. */
const STAGED = `<!doctype html><html><head><meta charset=utf-8><style>
  body { margin: 0 }
  @keyframes in { from { opacity: 0 } to { opacity: 1 } }
  @keyframes pop { from { opacity: 0; transform: scale(.6) } to { opacity: 1; transform: none } }
  @keyframes draw { from { stroke-dashoffset: 1 } to { stroke-dashoffset: 0 } }
  .pop { position: absolute; left: 600px; top: 100px; transform-origin: center; animation: pop 500ms ease-out 2.5s both }
  .draw { stroke-dasharray: 1; animation: draw 600ms ease-out 1s both }
  .in { position: absolute; left: 40px; top: 400px; font: 24px sans-serif; animation: in 400ms 3s both }
</style></head><body>
<div data-capture-stage style="position:fixed;inset:0">
  <div style="position:absolute;inset:0;background:#0b1020"></div>
  <div style="position:absolute;inset:0">
    <svg class=pop width=200 height=200 viewBox="0 0 200 200"><rect width=200 height=200 fill="#f59e0b"/><text x=100 y=110 text-anchor=middle>card</text></svg>
    <svg width=400 height=20 style="position:absolute;left:40px;top:40px"><path class=draw d="M0 10H400" pathLength=1 stroke="#22c55e" stroke-width=4 fill=none /></svg>
    <p class=in>The last line</p>
  </div>
</div>
<script>
  const cap = window.__LIEBSTOECKEL_CAPTURE__;
  if (cap) {
    window.__LIEBSTOECKEL_SLIDE_COUNT__ = 1;
    function render(i){
      window.__LIEBSTOECKEL_CAPTURE_READY__ = -1;
      requestAnimationFrame(function(){ requestAnimationFrame(function(){ window.__LIEBSTOECKEL_CAPTURE_READY__ = i; }); });
    }
    window.addEventListener('liebstoeckel:capture', function(e){ render(e.detail); });
    render(cap.index || 0);
  }
</script></body></html>`;

describe.skipIf(!hasChromium())("the walk's final state (headless)", () => {
  test("an animated SVG stays at its end after the SVG is laid out anew", async () => {
    const renderer = chromiumRenderer(async () => STAGED)!;
    let seen: { card: string; dash: string; line: string } | null = null;
    await renderer.visit!([0], async (_i, page: SlidePage) => {
      await finalState(page);
      seen = await page.evaluate(() => ({
        card: getComputedStyle(document.querySelector(".pop")!).opacity,
        dash: getComputedStyle(document.querySelector(".draw")!).strokeDashoffset,
        line: getComputedStyle(document.querySelector(".in")!).opacity,
      }));
    });
    expect(seen!).toEqual({ card: "1", dash: "0px", line: "1" });
  }, 60_000);
});
