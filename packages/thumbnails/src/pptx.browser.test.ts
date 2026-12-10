// The PowerPoint renderer draws a slide as it ends up, on its frozen clock: a staged entrance
// that runs longer than any fixed settle (lines one after the other, a card popping up in an
// SVG, a bar a script grows step by step) is complete in the picture, and the same on every run.
import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { hasChromium } from "./capture";
import { chromiumRenderer } from "./pptx";

/** A deck that speaks the capture protocol itself: one slide in a capture stage (the
 *  backdrop first, with an endless drift, then the slide's frame). Its six lines come in
 *  0.6 s apart, the SVG card pops up at 2.5 s, and a script grows a bar 20 px every 200 ms
 *  until it is 300 px wide (3 s). */
const STAGED = `<!doctype html><html><head><meta charset=utf-8><style>
  body { margin: 0; background: #000 }
  @keyframes in { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }
  @keyframes pop { from { opacity: 0; transform: scale(.6) } to { opacity: 1; transform: none } }
  @keyframes drift { to { transform: rotate(360deg) } }
  .line { position: absolute; left: 40px; width: 400px; height: 40px; background: #22c55e; animation: in 400ms ease-out both }
  .pop { position: absolute; left: 600px; top: 100px; transform-origin: center; animation: pop 500ms ease-out 2.5s both }
  #drift { position: absolute; right: 20px; bottom: 20px; width: 8px; height: 8px; background: #888; animation: drift 5s linear infinite }
  #late { position: absolute; left: 600px; top: 400px; width: 0; height: 40px; background: #38bdf8 }
</style></head><body>
<div data-capture-stage style="position:fixed;inset:0">
  <div style="position:absolute;inset:0;background:#0b1020"><div id=drift></div></div>
  <div style="position:absolute;inset:0">
    ${[0, 1, 2, 3, 4, 5].map((i) => `<div class=line style="top:${40 + i * 60}px;animation-delay:${i * 0.6}s"></div>`).join("")}
    <svg class=pop width=200 height=200 viewBox="0 0 200 200"><rect width=200 height=200 fill="#f59e0b"/></svg>
    <div id=late></div>
  </div>
</div>
<script>
  (function grow(w){ document.getElementById('late').style.width = w + 'px'; if (w < 300) setTimeout(function(){ grow(w + 20); }, 200); })(0);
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

/** The RGB of one pixel of a PNG (8-bit RGB or RGBA, as the browser writes it). */
function pixel(png: Uint8Array, x: number, y: number): [number, number, number] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let at = 8;
  let width = 0;
  let channels = 4;
  const idat: Uint8Array[] = [];
  while (at < png.length) {
    const n = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const body = png.subarray(at + 8, at + 8 + n);
    if (type === "IHDR") {
      width = new DataView(body.buffer, body.byteOffset).getUint32(0);
      channels = body[9] === 6 ? 4 : 3;
    }
    if (type === "IDAT") idat.push(body);
    at += 12 + n;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  let prev = new Uint8Array(stride);
  let row = prev;
  for (let r = 0; r <= y; r++) {
    const filter = raw[r * (stride + 1)]!;
    row = Uint8Array.from(raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels]! : 0;
      const b = prev[i]!;
      const c = i >= channels ? prev[i - channels]! : 0;
      const p = a + b - c;
      const pred = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? (Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c) : 0;
      row[i] = (row[i]! + pred) & 255;
    }
    prev = row;
  }
  return [row[x * channels]!, row[x * channels + 1]!, row[x * channels + 2]!];
}

const near = (got: [number, number, number], want: [number, number, number]) => got.every((v, i) => Math.abs(v - want[i]!) <= 6);

describe.skipIf(!hasChromium())("the PowerPoint renderer (headless)", () => {
  test("draws a staged entrance at its end, the same on every run", async () => {
    const renderer = chromiumRenderer(async () => STAGED)!;
    const first = (await renderer.render([{ index: 0, slide: true, backdrop: true }])).get(0)!;
    const slide = first.slide!;
    // Device scale 2: the last line (in at 3 s), the card (2.5 s) and the bar's last 20 px (3 s).
    expect(near(pixel(slide, 2 * 240, 2 * 360), [0x22, 0xc5, 0x5e])).toBe(true);
    expect(near(pixel(slide, 2 * 700, 2 * 200), [0xf5, 0x9e, 0x0b])).toBe(true);
    expect(near(pixel(slide, 2 * 890, 2 * 420), [0x38, 0xbd, 0xf8])).toBe(true);
    // The backdrop leaves the slide's frame out.
    expect(near(pixel(first.backdrop!, 2 * 240, 2 * 360), [0x0b, 0x10, 0x20])).toBe(true);
    const again = (await renderer.render([{ index: 0, slide: true, backdrop: true }])).get(0)!;
    expect(Buffer.from(again.slide!).equals(Buffer.from(slide))).toBe(true);
    expect(Buffer.from(again.backdrop!).equals(Buffer.from(first.backdrop!))).toBe(true);
  }, 60_000);
});
