// The self-check draws what the export is about to write back in the browser: the walk's
// nodes as HTML and SVG at the places and with the values the file states, over the deck's own
// backdrop, in the page the slide was walked in (so its fonts are there). The HTML is built
// here; `putEcho` puts it on the page.
//
// It holds the nodes to the format's limits, as the file does: words at 400 or 700, no
// automatic optical sizing, the browser's line breaks and no wrapping, a text box at
// the file's frame (with its slack), a shape's stroke on its outline, pictures stretched over
// their frames. What it cannot see is what only another application draws differently (its
// text engine, its gradients); that is what the rules (rules.ts) are for. A font's variation
// axes set by the slide (`"opsz" 144`) are kept: the file names the font and leaves its face to
// the application, so the check judges where the words sit, not which face draws them.

import type { Box, Paint, WalkNode, WalkText } from "./types";
import { textFrame } from "./drawingml";
import { cssFamily } from "./font";
import type { Cmd } from "./svg";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n2 = (v: number) => String(Math.round(v * 100) / 100);
const pos = (b: Box) => `position:absolute;left:${n2(b.x)}px;top:${n2(b.y)}px;width:${n2(b.w)}px;height:${n2(b.h)}px`;

function rgba(hex: string, alpha: number): string {
  const h = hex.replace(/^#/, "");
  const v = (k: number) => parseInt(h.slice(k, k + 2), 16) || 0;
  return `rgba(${v(0)},${v(2)},${v(4)},${Math.round(alpha * 1000) / 1000})`;
}

function textHtml(t: WalkText): string {
  const f = textFrame(t);
  const align = { l: "left", ctr: "center", r: "right", just: "justify" }[t.align];
  const paras = t.paragraphs
    .map((p, k) => {
      const lh = t.lineHeight > 0 ? `${n2(t.lineHeight)}px` : "normal";
      const b = p.bullet;
      const lead = b
        ? `<span style="display:inline-block;width:${n2(Math.max(0, -b.indent))}px;text-indent:0;font-family:${esc(cssFamily(b.family, b.generic))};font-size:${n2(b.size)}px;color:${esc(b.color)}">${esc(b.char)}</span>`
        : "";
      const runs = p.runs
        .map((r) => {
          const deco = [r.underline ? "underline" : "", r.strike ? "line-through" : ""].filter(Boolean).join(" ") || "none";
          return `<span style="font-family:${esc(cssFamily(r.family, r.generic))};font-size:${n2(r.size)}px;font-weight:${r.bold ? 700 : 400};font-style:${r.italic ? "italic" : "normal"};font-variation-settings:${r.variation ? esc(r.variation) : "normal"};color:${rgba(r.color, r.alpha)};letter-spacing:${n2(r.spacing)}px;text-transform:${r.caps ? "uppercase" : "none"};text-decoration:${deco}">${esc(r.text)}</span>`;
        })
        .join("");
      const indent = b ? `padding-left:${n2(b.marL)}px;text-indent:${n2(b.indent)}px;` : "";
      // The paragraph is set in the box's own font, so its line boxes (the strut) are as high
      // as its words' and the lines sit at the stated pitch, as in the file.
      return `<div style="${indent}font-family:${esc(cssFamily(t.family, t.generic))};font-size:${n2(t.size)}px;line-height:${lh};margin-top:${k === 0 ? 0 : n2(p.spaceBefore ?? 0)}px">${lead}${runs || "&#8203;"}</div>`;
    })
    .join("");
  return `<div style="${pos(f)};white-space:pre;text-align:${align};font-optical-sizing:none;font-variation-settings:normal;font-variant-numeric:normal">${paras}</div>`;
}

function paintAttr(p: Paint, what: "fill" | "stroke", id: string): { attr: string; defs: string } {
  if (p.kind === "none") return { attr: `${what}="none"`, defs: "" };
  if (p.kind === "solid") return { attr: `${what}="#${p.color.replace(/^#/, "")}" ${what}-opacity="${p.alpha}"`, defs: "" };
  const stops = p.stops.map((s) => `<stop offset="${s.pos}" stop-color="#${s.color.replace(/^#/, "")}" stop-opacity="${s.alpha}"/>`).join("");
  if (p.kind === "linear") {
    // The format's angle: 0 runs left to right, growing clockwise (y down), over the box.
    const a = (p.angle * Math.PI) / 180;
    const [dx, dy] = [Math.cos(a) / 2, Math.sin(a) / 2];
    return { attr: `${what}="url(#${id})"`, defs: `<linearGradient id="${id}" x1="${n2(0.5 - dx)}" y1="${n2(0.5 - dy)}" x2="${n2(0.5 + dx)}" y2="${n2(0.5 + dy)}">${stops}</linearGradient>` };
  }
  return { attr: `${what}="url(#${id})"`, defs: `<radialGradient id="${id}" cx="${n2(p.cx)}" cy="${n2(p.cy)}" r="0.71">${stops}</radialGradient>` };
}

function pathD(cmds: readonly Cmd[], at: Box): string {
  return cmds
    .map((c) => {
      if (c.op === "Z") return "Z";
      const pts = c.p.map((v, j) => n2(v + (j % 2 ? at.y : at.x)));
      return `${c.op}${pts.join(" ")}`;
    })
    .join("");
}

function shapeHtml(s: Extract<WalkNode, { kind: "shape" }>, id: string): string {
  const fill = paintAttr(s.fill, "fill", `${id}f`);
  const stroke = s.stroke.kind === "none" || s.weight <= 0 ? { attr: 'stroke="none"', defs: "" } : paintAttr(s.stroke, "stroke", `${id}s`);
  const sw = stroke.defs || s.stroke.kind !== "none" ? ` stroke-width="${n2(s.weight)}" stroke-linecap="round" stroke-linejoin="round"` : "";
  const f = s.frame;
  const g = s.geom;
  const body =
    g.kind === "rect"
      ? `<rect x="${n2(f.x)}" y="${n2(f.y)}" width="${n2(f.w)}" height="${n2(f.h)}"`
      : g.kind === "roundRect"
        ? `<rect x="${n2(f.x)}" y="${n2(f.y)}" width="${n2(f.w)}" height="${n2(f.h)}" rx="${n2(Math.min(g.radius, f.w / 2, f.h / 2))}"`
        : g.kind === "ellipse"
          ? `<ellipse cx="${n2(f.x + f.w / 2)}" cy="${n2(f.y + f.h / 2)}" rx="${n2(f.w / 2)}" ry="${n2(f.h / 2)}"`
          : `<path d="${pathD(g.cmds, f)}"`;
  return `<svg width="1280" height="720" viewBox="0 0 1280 720" style="position:absolute;left:0;top:0;overflow:visible"><defs>${fill.defs}${stroke.defs}</defs>${body} ${fill.attr} ${stroke.attr}${sw}/></svg>`;
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** The nodes as HTML over a 1280x720 canvas, in drawing order. */
export function echoHtml(nodes: readonly WalkNode[]): string {
  let k = 0;
  const one = (n: WalkNode): string => {
    k++;
    switch (n.kind) {
      case "text":
        return textHtml(n);
      case "shape":
        return shapeHtml(n, `e${k}`);
      case "picture":
        return n.png ? `<img alt="" src="data:image/png;base64,${b64(n.png)}" style="${pos(n.frame)}">` : "";
      case "group":
        return n.children.map(one).join("");
    }
  };
  return `<div style="position:absolute;left:0;top:0;width:1280px;height:720px;overflow:hidden">${nodes.map(one).join("")}</div>`;
}

/** Hide the slide's own drawing and put `html` in its place (the slide's box, canvas pixels
 *  scaled to the page), once its fonts and pictures are ready. Runs in the page:
 *  self-contained. */
export function putEcho(arg: { html: string; x: number; y: number; k: number }): Promise<boolean> {
  document.getElementById("walk-echo")?.remove();
  document.getElementById("walk-echo-hide")?.remove();
  const hide = document.createElement("style");
  hide.id = "walk-echo-hide";
  hide.textContent = '[data-walk="0"],[data-walk="0"] *,[data-walk="0"]::before,[data-walk="0"]::after,[data-walk="0"] *::before,[data-walk="0"] *::after{visibility:hidden!important}';
  document.head.appendChild(hide);
  const box = document.createElement("div");
  box.id = "walk-echo";
  box.style.cssText = `position:fixed;left:${arg.x}px;top:${arg.y}px;width:1280px;height:720px;transform-origin:0 0;transform:scale(${1 / arg.k});z-index:2147483647;pointer-events:none`;
  box.innerHTML = arg.html;
  document.body.appendChild(box);
  const imgs = Array.from(box.querySelectorAll("img"));
  return Promise.all([document.fonts.ready, ...imgs.map((i) => (i.complete ? Promise.resolve() : i.decode().catch(() => {})))]).then(() => true);
}

/** Take the echo away and show the slide again. Runs in the page: self-contained. */
export function takeEcho(): void {
  document.getElementById("walk-echo")?.remove();
  document.getElementById("walk-echo-hide")?.remove();
}
