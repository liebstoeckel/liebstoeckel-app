// The walk's browser side: a slide shown by the renderer the export hands in (the PNG
// export's capture mode, 1280x720, on a frozen clock), brought to its final state, read into
// a capture (every element's box and style, every text node's characters by line), and then
// the pictures the plan asks for, each element drawn alone on a transparent ground at its
// place, at device scale 2; then, when asked, the rules and the self-check (check.ts). The
// page draws at the weights the file can state, so the words the walk reads, its pictures
// and the self-check's render agree with what the file holds.
//
// The functions that run in the page are sent to it as source: each one closes over nothing
// and takes what it needs as its argument. The package itself never launches a browser.

import type { SlidePage, SlideRenderer } from "../source/model";
import type { Box, Capture, WalkNode } from "./types";
import { checkPage, checkSlide, drawPlanned, isolate, unisolate, type LoopLog, type LoopOptions } from "./check";
import { putEcho, takeEcho } from "./echo";
import { resolveFonts } from "./font";

/** Read the slide shown in the capture stage. Runs in the page: self-contained. */
export function capturePage(): (Capture & { origin: { x: number; y: number }; k: number }) | null {
  const stage = document.querySelector("[data-capture-stage]");
  const frame = stage?.lastElementChild as HTMLElement | null;
  if (!frame) return null;
  const fb = frame.getBoundingClientRect();
  if (!fb.height) return null;
  const k = 720 / fb.height;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const rel = (r: { x: number; y: number; width: number; height: number }) => ({ x: r2((r.x - fb.x) * k), y: r2((r.y - fb.y) * k), w: r2(r.width * k), h: r2(r.height * k) });
  const px = (v: string) => parseFloat(v) || 0;
  const els: Capture["els"] = [];
  const inline: Capture["inline"] = [];
  // The named families of each font stack the page can draw: a loaded web font, or a face
  // installed here (it draws the sample at another width than two generic faces do, against
  // which it is the first choice). A quoted keyword is a name no face has, so it is never
  // usable; the Bun side skips the keywords themselves (font.ts).
  const loadedFaces = new Set<string>();
  document.fonts.forEach((f) => {
    if (f.status === "loaded") loadedFaces.add(f.family.replace(/["']/g, "").trim().toLowerCase());
  });
  const probeCtx = document.createElement("canvas").getContext("2d");
  const faceSeen = new Map<string, boolean>();
  const faces: string[] = [];
  const probeStack = (stack: string) => {
    for (const raw of stack.split(",")) {
      const name = raw.replace(/["']/g, "").trim();
      const key = name.toLowerCase();
      if (!name || faceSeen.has(key)) continue;
      let ok = loadedFaces.has(key);
      if (!ok && probeCtx) {
        for (const g of ["monospace", "serif"]) {
          probeCtx.font = `72px ${g}`;
          const base = probeCtx.measureText("mmmmmmmmmmlli10WQ@").width;
          probeCtx.font = `72px "${name.replace(/["\\]/g, "")}", ${g}`;
          if (Math.abs(probeCtx.measureText("mmmmmmmmmmlli10WQ@").width - base) > 0.01) {
            ok = true;
            break;
          }
        }
      }
      faceSeen.set(key, ok);
      if (ok) faces.push(name);
    }
  };
  const REPLACED = new Set(["img", "canvas", "video", "iframe", "object", "embed", "picture", "audio", "math"]);
  const pseudo = (el: Element, which: string) => {
    const c = getComputedStyle(el, which).content;
    return !c || c === "none" || c === "normal" ? "none" : c;
  };
  const attrsOf = (el: Element, names: string[]) => {
    const out: Record<string, string> = {};
    for (const n of names) {
      const v = el.getAttribute(n);
      if (v !== null) out[n] = v;
    }
    return out;
  };
  const visit = (el: Element, parent: number | null, opacity: number, inSvg: boolean) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none") return;
    const tag = el.tagName.toLowerCase();
    const i = els.length;
    el.setAttribute("data-walk", String(i));
    const own = parseFloat(cs.opacity);
    const op = opacity * (Number.isFinite(own) ? own : 1);
    const r = el.getBoundingClientRect();
    const box = rel(r);
    const bt = px(cs.borderTopWidth) * k;
    const br = px(cs.borderRightWidth) * k;
    const bb = px(cs.borderBottomWidth) * k;
    const bl = px(cs.borderLeftWidth) * k;
    const pt = px(cs.paddingTop) * k;
    const pr = px(cs.paddingRight) * k;
    const pb = px(cs.paddingBottom) * k;
    const pl = px(cs.paddingLeft) * k;
    const content = { x: r2(box.x + bl + pl), y: r2(box.y + bt + pt), w: r2(Math.max(0, box.w - bl - br - pl - pr)), h: r2(Math.max(0, box.h - bt - bb - pt - pb)) };
    const visible = cs.visibility === "visible" && op > 0.001;
    const side = (w: string, s: string, c: string) => ({ w: r2(px(w) * k), style: s, color: c });
    const rec: Capture["els"][number] = {
      i,
      parent,
      tag,
      cls: (el.getAttribute("class") ?? "").toLowerCase(),
      box,
      content,
      rects: /^inline/.test(cs.display) && !inSvg ? Array.from(el.getClientRects()).map(rel) : [],
      display: cs.display,
      position: cs.position,
      zIndex: cs.zIndex,
      visible,
      opacity: Number.isFinite(own) ? own : 1,
      bg: cs.backgroundColor,
      bgImage: cs.backgroundImage,
      bgClip: cs.backgroundClip || (cs as unknown as Record<string, string>).webkitBackgroundClip || "",
      border: [side(cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor), side(cs.borderRightWidth, cs.borderRightStyle, cs.borderRightColor), side(cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor), side(cs.borderLeftWidth, cs.borderLeftStyle, cs.borderLeftColor)],
      radius: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map((v) => v.split(" ").map((p) => (p.endsWith("px") ? `${r2(px(p) * k)}px` : p)).join(" ")) as [string, string, string, string],
      shadow: cs.boxShadow,
      filter: cs.filter,
      backdrop: cs.backdropFilter,
      blend: cs.mixBlendMode,
      mask: cs.maskImage && cs.maskImage !== "none" ? cs.maskImage : (cs as unknown as Record<string, string>).webkitMaskImage && (cs as unknown as Record<string, string>).webkitMaskImage !== "none" ? (cs as unknown as Record<string, string>).webkitMaskImage! : "none",
      clip: cs.clipPath,
      transform: cs.transform,
      overflow: `${cs.overflowX} ${cs.overflowY}`,
      textShadow: cs.textShadow,
      listStyle: cs.listStyleType,
      markerColor: tag === "li" ? getComputedStyle(el, "::marker").color : "",
      before: pseudo(el, "::before"),
      after: pseudo(el, "::after"),
    };
    if (tag === "a" && el.getAttribute("href")) rec.href = (el as HTMLAnchorElement).href;
    if (REPLACED.has(tag)) rec.replaced = true;
    // What the element says it is: a heading by its role and level, a layout's part.
    const role = el.getAttribute("role");
    if (role) rec.role = role.trim().toLowerCase().slice(0, 40);
    const level = parseInt(el.getAttribute("aria-level") ?? "", 10);
    if (Number.isFinite(level)) rec.level = level;
    const part = el.getAttribute("data-lst-part");
    if (part) rec.part = part.slice(0, 40);
    if (inSvg && el instanceof SVGGraphicsElement) {
      const m = el.getScreenCTM();
      const extras: string[] = [];
      if (cs.filter !== "none" || el.getAttribute("filter")) extras.push("filter");
      if ((cs.maskImage && cs.maskImage !== "none") || el.getAttribute("mask")) extras.push("mask");
      if (cs.clipPath !== "none" || el.getAttribute("clip-path")) extras.push("clip-path");
      if (["markerStart", "markerMid", "markerEnd"].some((p) => (cs as unknown as Record<string, string>)[p] && (cs as unknown as Record<string, string>)[p] !== "none")) extras.push("marker");
      if (cs.strokeDasharray && cs.strokeDasharray !== "none") extras.push("dash");
      const svg: NonNullable<Capture["els"][number]["svg"]> = {
        attrs: attrsOf(el, ["d", "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r", "x1", "y1", "x2", "y2", "points"]),
        ctm: m ? [r2(m.a * k * 1e4) / 1e4, r2(m.b * k * 1e4) / 1e4, r2(m.c * k * 1e4) / 1e4, r2(m.d * k * 1e4) / 1e4, r2((m.e - fb.x) * k), r2((m.f - fb.y) * k)] : [1, 0, 0, 1, 0, 0],
        fill: cs.fill,
        stroke: cs.stroke,
        strokeWidth: px(cs.strokeWidth),
        fillOpacity: parseFloat(cs.fillOpacity) || 0,
        strokeOpacity: parseFloat(cs.strokeOpacity) || 0,
        extras,
      };
      const ref = /url\("?#([^")]+)"?\)/.exec(cs.fill)?.[1];
      const g = ref ? document.getElementById(ref) : null;
      if (g && (g.tagName.toLowerCase() === "lineargradient" || g.tagName.toLowerCase() === "radialgradient")) {
        svg.gradient = {
          kind: g.tagName.toLowerCase() === "lineargradient" ? "linear" : "radial",
          units: g.getAttribute("gradientUnits") ?? "objectBoundingBox",
          attrs: attrsOf(g, ["x1", "y1", "x2", "y2", "cx", "cy", "r", "fx", "fy"]),
          stops: Array.from(g.querySelectorAll("stop")).map((s) => {
            const sc = getComputedStyle(s);
            const off = s.getAttribute("offset") ?? "0";
            return { offset: off.endsWith("%") ? parseFloat(off) / 100 : parseFloat(off) || 0, color: sc.stopColor, opacity: parseFloat(sc.stopOpacity) };
          }),
          transformed: !!g.getAttribute("gradientTransform") || !!g.getAttribute("href") || !!g.getAttribute("xlink:href"),
        };
      }
      rec.svg = svg;
    }
    els.push(rec);
    if (rec.replaced) return;
    const svgHere = inSvg || tag === "svg";
    // A page built with edit stamps: one entry per text child, in order (MDX only).
    const stampAttr = el.getAttribute("data-lst-t");
    const cut = stampAttr === null ? -1 : stampAttr.lastIndexOf("|");
    const stampEntries = cut < 0 ? null : stampAttr!.slice(cut + 1).split(";");
    let textAt = -1;
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) textAt++;
      if (child.nodeType === Node.ELEMENT_NODE) {
        if ((child as Element).tagName.toLowerCase() === "br" && !svgHere) inline.push({ kind: "br", el: i });
        else visit(child as Element, i, op, svgHere);
        continue;
      }
      if (child.nodeType !== Node.TEXT_NODE || svgHere) continue;
      const data = (child as Text).data;
      if (!data) continue;
      const segs: Array<{ text: string; box: Box | null }> = [];
      const range = document.createRange();
      let at = 0;
      let cur: { text: string; box: Box | null } | null = null;
      for (const ch of data) {
        range.setStart(child, at);
        range.setEnd(child, at + ch.length);
        at += ch.length;
        const rects = range.getClientRects();
        const rr = rects.length ? rects[rects.length - 1]! : null;
        const b = rr && (rr.width > 0 || rr.height > 0) && !(/\s/.test(ch) && rr.width === 0) ? rel(rr) : null;
        if (!b) {
          if (cur) cur.text += ch;
          else segs.push((cur = { text: ch, box: null }));
          continue;
        }
        if (cur?.box) {
          const overlap = Math.min(cur.box.y + cur.box.h, b.y + b.h) - Math.max(cur.box.y, b.y);
          if (overlap >= 0.5 * Math.min(cur.box.h, b.h)) {
            const x0 = Math.min(cur.box.x, b.x);
            const y0 = Math.min(cur.box.y, b.y);
            cur.box = { x: x0, y: y0, w: r2(Math.max(cur.box.x + cur.box.w, b.x + b.w) - x0), h: r2(Math.max(cur.box.y + cur.box.h, b.y + b.h) - y0) };
            cur.text += ch;
            continue;
          }
        } else if (cur && !cur.box) {
          cur.text += ch;
          cur.box = b;
          continue;
        }
        segs.push((cur = { text: ch, box: b }));
      }
      probeStack(cs.fontFamily);
      const lh = cs.lineHeight === "normal" ? 0 : r2(px(cs.lineHeight) * k);
      const ls = cs.letterSpacing === "normal" ? 0 : r2(px(cs.letterSpacing) * k);
      inline.push({
        kind: "text",
        el: i,
        segs,
        style: {
          family: (cs.fontFamily.split(",")[0] ?? "").replace(/["']/g, "").trim(),
          stack: cs.fontFamily,
          size: r2(px(cs.fontSize) * k),
          weight: parseInt(cs.fontWeight, 10) || 400,
          italic: cs.fontStyle !== "normal",
          color: cs.color,
          transform: cs.textTransform,
          letterSpacing: ls,
          lineHeight: lh,
          decoration: cs.textDecorationLine,
          align: cs.textAlign,
          whiteSpace: cs.whiteSpace,
          opacity: Math.round(op * 1000) / 1000,
          variation: cs.fontVariationSettings,
        },
        ...(stampEntries && stampEntries[textAt] !== undefined ? { stamp: `${stampAttr!.slice(0, cut)}|${stampEntries[textAt]}` } : {}),
      });
    }
  };
  visit(frame, null, 1, false);
  return { els, inline, faces, origin: { x: fb.x, y: fb.y }, k };
}

/** A signature of the slide's layout and words, to see it has stopped moving. Runs in the page. */
export function layoutSignature(): string {
  const frame = document.querySelector("[data-capture-stage]")?.lastElementChild;
  if (!frame) return "";
  const parts: string[] = [(frame as HTMLElement).innerText];
  for (const el of frame.querySelectorAll("*")) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    parts.push(`${Math.round(r.x * 10)},${Math.round(r.y * 10)},${Math.round(r.width * 10)},${Math.round(r.height * 10)},${cs.opacity},${cs.transform}`);
  }
  return parts.join("|");
}

export const settled = (): boolean =>
  document.getAnimations().every((a) => {
    if (a.playState !== "running") return true;
    const end = a.effect?.getComputedTiming().endTime;
    return typeof end === "number" && !Number.isFinite(end);
  });

/** Lay out every SVG of the slide anew. Chromium sizes SVG text with a font scaled to the
 *  text's scale on screen when it was last laid out, and a transform the slide enters with
 *  (run on the compositor) does not lay it out again when it ends: the text keeps whatever
 *  scale the last layout during the entry saw, which differs from run to run by thousandths
 *  of a pixel and shows in the antialiasing of its pictures. Taking each SVG out of the
 *  layout and putting it back lays its text out at the final scale. That restarts the CSS
 *  animations inside it (an arrow drawn in, a card popping up), so those are brought to their
 *  end again before the layout that puts it back. Runs in the page. */
export function relayoutSvg(): number {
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
  // Reading the animations brings the style up to date (the restarted ones exist from then
  // on) without laying out; the layout comes after they are at their end.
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

/** Bring every finite animation the browser runs itself (CSS, Web Animations) to its end;
 *  an endless one stays where the page's clock has it. Gives how many it ended. Runs in the
 *  page. */
export function finishAnimations(): number {
  let n = 0;
  for (const a of document.getAnimations()) {
    if (a.playState === "finished" || a.playState === "idle") continue;
    const end = a.effect?.getComputedTiming().endTime;
    if (typeof end !== "number" || !Number.isFinite(end)) continue;
    try {
      a.finish();
      n++;
    } catch {
      // an animation that cannot be finished (no effect) is left as it is
    }
  }
  return n;
}

/** Wait until the slide has stopped moving: its animations at their end, then the layout and
 *  its words the same over five steps of the page's clock (100 ms each: a JS-driven count-up
 *  never shows as an animation), then its SVG laid out at the final scale. */
export async function finalState(page: SlidePage): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  let last = "";
  let same = 0;
  for (let t = 0; t < 100 && same < 5; t++) {
    await page.evaluate(finishAnimations);
    await page.advance(100);
    await page.wait(20);
    await page.evaluate(finishAnimations);
    const sig = await page.evaluate(layoutSignature);
    same = sig === last ? same + 1 : 0;
    last = sig;
  }
  if (await page.evaluate(relayoutSvg)) await page.advance(32);
}

export interface WalkedSlide {
  capture: Capture;
  /** What the file holds of the slide: the plan, with what the loop turned into pictures. */
  nodes: WalkNode[];
  /** The plan as the walk made it, before the loop. */
  initial: WalkNode[];
  /** What the loop did; null when it did not run. A slide it left at the floor is one
   *  picture (`loop.floor`), and `nodes` is then the plan. */
  loop: LoopLog | null;
}

export interface WalkOptions {
  /** The walk nodes of a capture (the plan; empty to read the capture alone). */
  plan(cap: Capture): WalkNode[];
  /** Another build of the deck to show instead of the renderer's own. */
  html?: string;
  /** The rules and the self-check (or another measure) after the plan; null or left out:
   *  the plan as it is. */
  loop?: LoopOptions | null;
  /** Called with each slide once it is walked (and checked), in the page it was walked in. */
  onSlide?(index: number, walked: WalkedSlide, page: SlidePage): Promise<void> | void;
}

/** Thrown when the renderer cannot show slides to walk them. */
export class WalkUnavailable extends Error {}

/** Walk slides (0-based) through the renderer: each slide's capture and its plan, with the
 *  pictures the plan asks for drawn, and the loop run over it when asked. A slide that fails
 *  is left out of the result and handed to `onError` (without one, the failure is thrown). */
export async function walkSlides(renderer: SlideRenderer, indices: readonly number[], opts: WalkOptions & { onError?(index: number, e: Error): void }): Promise<Map<number, WalkedSlide>> {
  const out = new Map<number, WalkedSlide>();
  if (!indices.length) return out;
  if (!renderer.visit) throw new WalkUnavailable("the renderer cannot show slides to walk them");
  const fail = (index: number, e: unknown) => {
    const err = e instanceof Error ? e : new Error(String(e));
    if (!opts.onError) throw err;
    opts.onError(index, err);
  };
  try {
    await renderer.visit(
      indices,
      async (index, page) => {
        try {
          const w = await walkOne(page, index, opts);
          out.set(index, w);
          await opts.onSlide?.(index, w, page);
        } catch (e) {
          fail(index, e);
        }
      },
      opts.html ? { html: opts.html } : {},
    );
  } catch (e) {
    // The browser itself failed: every slide not walked yet failed with it.
    if (!opts.onError) throw e;
    for (const i of indices) if (!out.has(i)) fail(i, e);
  }
  return out;
}

/** Set every element's weight to one the file can state (600 and up as 700, the rest as
 *  400), now and as the page changes, and turn off optical sizing and figure styles, which a
 *  file cannot state either: what the walk reads, its pictures and the slide's render are then
 *  what the file can hold. Runs in the page: self-contained. */
export function formatWeights(): boolean {
  if (document.getElementById("walk-weights")) return false;
  const style = document.createElement("style");
  style.id = "walk-weights";
  style.textContent = "*,*::before,*::after{font-optical-sizing:none!important;font-variant-numeric:normal!important}";
  document.head.appendChild(style);
  const fix = () => {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
      const w = Number(getComputedStyle(el).fontWeight);
      if (!w || w === 400 || w === 700) continue;
      el.style.setProperty("font-weight", w >= 600 ? "700" : "400", "important");
    }
  };
  let queued = false;
  fix();
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      fix();
    });
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"] });
  return true;
}

/** One slide shown in the page: at the weights the file can state, its final state, its
 *  capture, its plan and pictures, and the loop. */
async function walkOne(page: SlidePage, index: number, opts: WalkOptions): Promise<WalkedSlide> {
  await page.evaluate(formatWeights);
  await finalState(page);
  const cap = await page.evaluate(capturePage);
  if (!cap) throw new Error(`slide ${index + 1}: no slide frame in the capture stage`);
  // Each text's face: the first of its stack the page could draw, not a CSS keyword.
  const capture: Capture = resolveFonts({ els: cap.els, inline: cap.inline, ...(cap.faces ? { faces: cap.faces } : {}) });
  const initial = opts.plan(capture);
  const at = checkPage(page, cap);
  await drawPlanned(initial, at.draw);
  if (!opts.loop) return { capture, nodes: initial, initial, loop: null };
  const r = await checkSlide(index, capture, initial, at, opts.loop);
  return { capture, nodes: r.nodes ?? initial, initial, loop: r.log };
}

/** A frame on the slide (canvas pixels) as a clip of the viewport (CSS pixels). */
export function clipOf(frame: Box, at: { origin: { x: number; y: number }; k: number }): { x: number; y: number; width: number; height: number } {
  return { x: at.origin.x + frame.x / at.k, y: at.origin.y + frame.y / at.k, width: frame.w / at.k, height: frame.h / at.k };
}

/** The functions the walk runs in the page, for the check that each is self-contained. */
export const IN_PAGE = { capturePage, layoutSignature, isolate, unisolate, settled, relayoutSvg, finishAnimations, formatWeights, putEcho, takeEcho } as const;
