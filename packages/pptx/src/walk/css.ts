// Computed CSS values, read as what the format can state: a colour as RRGGBB with its
// opacity, a gradient as its stops and direction, a radius in pixels. Each answers null
// when the value is beyond what it reads, and the walk then takes the element as a picture.

import type { CapBorder, Paint } from "./types.ts";

export interface Rgba {
  /** RRGGBB, upper case. */
  hex: string;
  /** 0 to 1. */
  alpha: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const hex2 = (v: number) => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0").toUpperCase();
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** A number or percentage of `full` (`50%` of 1 is 0.5). */
function num(v: string, full = 1): number | null {
  const t = v.trim();
  if (t === "none") return 0;
  const n = parseFloat(t);
  if (!Number.isFinite(n)) return null;
  return t.endsWith("%") ? (n / 100) * full : n;
}

/** Linear sRGB to the gamma-encoded value. */
const gamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}

/** A colour as the browser computes it (`rgb()`, `rgba()`, `color(srgb ...)`, `oklab()`,
 *  `oklch()`, a hex, `transparent`), or null for a form it does not read. */
export function parseColor(input: string): Rgba | null {
  const s = input.trim().toLowerCase();
  if (!s || s === "transparent" || s === "none") return { hex: "000000", alpha: 0 };
  const hex = /^#([0-9a-f]{3,8})$/.exec(s);
  if (hex) {
    let h = hex[1]!;
    if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    return { hex: h.slice(0, 6).toUpperCase(), alpha: h.length === 8 ? round3(parseInt(h.slice(6), 16) / 255) : 1 };
  }
  const fn = /^([a-z-]+)\((.*)\)$/.exec(s);
  if (!fn) return null;
  const [, name, body] = fn as unknown as [string, string, string];
  // Arguments, either comma separated or space separated with `/ alpha`.
  let parts: string[];
  let alphaPart: string | undefined;
  if (body.includes(",")) {
    parts = body.split(",").map((p) => p.trim());
    if (parts.length === 4) alphaPart = parts.pop();
  } else {
    const [main, a] = body.split("/");
    parts = main!.trim().split(/\s+/);
    alphaPart = a?.trim();
  }
  const alpha = alphaPart === undefined ? 1 : num(alphaPart);
  if (alpha === null) return null;
  let rgb: [number, number, number] | null = null;
  if (name === "rgb" || name === "rgba") {
    if (parts.length !== 3) return null;
    const v = parts.map((p) => num(p, 255));
    if (v.some((x) => x === null)) return null;
    rgb = (v as number[]).map((x) => x / 255) as [number, number, number];
  } else if (name === "color") {
    if (parts[0] !== "srgb" || parts.length !== 4) return null;
    const v = parts.slice(1).map((p) => num(p));
    if (v.some((x) => x === null)) return null;
    rgb = v as [number, number, number];
  } else if (name === "oklab" || name === "oklch") {
    if (parts.length !== 3) return null;
    const L = num(parts[0]!);
    if (L === null) return null;
    let a: number, b: number;
    if (name === "oklab") {
      const pa = num(parts[1]!, 0.4);
      const pb = num(parts[2]!, 0.4);
      if (pa === null || pb === null) return null;
      a = pa;
      b = pb;
    } else {
      const c = num(parts[1]!, 0.4);
      const h = parts[2] === "none" ? 0 : parseFloat(parts[2]!);
      if (c === null || !Number.isFinite(h)) return null;
      a = c * Math.cos((h * Math.PI) / 180);
      b = c * Math.sin((h * Math.PI) / 180);
    }
    rgb = oklabToRgb(L, a, b);
  } else return null;
  return { hex: rgb.map(hex2).join(""), alpha: round3(clamp01(alpha)) };
}

/** Split a CSS list at its top-level commas (not those inside parentheses). */
export function splitTop(s: string, sep = ","): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === sep && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** A colour stop (`rgb(1, 2, 3) 40%`): the colour and its position (0 to 1), or null. */
function stopOf(s: string): { color: Rgba; pos: number | null } | null {
  const m = /^(.*?\))\s*(-?[\d.]+%)?\s*(-?[\d.]+%)?$/.exec(s.trim()) ?? /^([#a-z0-9]+)\s*(-?[\d.]+%)?$/.exec(s.trim());
  if (!m) return null;
  const color = parseColor(m[1]!);
  if (!color) return null;
  if (m[3]) return null; // a two-position stop (a hard band)
  return { color, pos: m[2] ? parseFloat(m[2]) / 100 : null };
}

/** Stops with every position filled in (missing ones spread evenly, as CSS does). */
function placed(stops: Array<{ color: Rgba; pos: number | null }>): Array<{ pos: number; color: string; alpha: number }> | null {
  if (stops.length < 2) return null;
  const pos = stops.map((s) => s.pos);
  if (pos[0] === null) pos[0] = 0;
  if (pos[pos.length - 1] === null) pos[pos.length - 1] = 1;
  for (let i = 1; i < pos.length - 1; i++) {
    if (pos[i] !== null) continue;
    let j = i;
    while (pos[j] === null) j++;
    const from = pos[i - 1]!;
    const to = pos[j]!;
    for (let k = i; k < j; k++) pos[k] = from + ((to - from) * (k - i + 1)) / (j - i + 1);
  }
  if (pos.some((p, i) => p! < 0 || p! > 1 || (i > 0 && p! < pos[i - 1]!))) return null;
  return stops.map((s, i) => ({ pos: round3(pos[i]!), color: s.color.hex, alpha: s.color.alpha }));
}

const SIDES: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270, "top right": 45, "right top": 45, "bottom right": 135, "right bottom": 135, "bottom left": 225, "left bottom": 225, "top left": 315, "left top": 315 };

/** A background image the format can draw as a fill: one linear or radial gradient. The
 *  linear angle is DrawingML's (0 runs left to right, clockwise in degrees); a radial one
 *  has its centre as a share of the box. `w`, `h`: the box, for a corner direction. */
export function parseGradient(image: string, w = 1, h = 1): Paint | null {
  const layers = splitTop(image.trim());
  if (layers.length !== 1) return null;
  const m = /^(repeating-)?(linear|radial)-gradient\((.*)\)$/s.exec(layers[0]!);
  if (!m || m[1]) return null;
  const args = splitTop(m[3]!);
  if (m[2] === "linear") {
    let css = 180;
    const first = args[0]!;
    if (/^-?[\d.]+(deg|turn|rad|grad)$/.test(first)) {
      const n = parseFloat(first);
      css = first.endsWith("turn") ? n * 360 : first.endsWith("rad") ? (n * 180) / Math.PI : first.endsWith("grad") ? n * 0.9 : n;
      args.shift();
    } else if (first.startsWith("to ")) {
      const dir = first.slice(3).trim();
      if (!(dir in SIDES)) return null;
      css = SIDES[dir]!;
      // A corner points along the box's diagonal, not at 45 degrees.
      if (dir.includes(" ")) {
        const a = (Math.atan2(w, h) * 180) / Math.PI;
        css = dir.includes("top") ? (dir.includes("right") ? a : 360 - a) : dir.includes("right") ? 180 - a : 180 + a;
      }
      args.shift();
    }
    const stops = args.map(stopOf);
    if (stops.some((s) => !s)) return null;
    const p = placed(stops as Array<{ color: Rgba; pos: number | null }>);
    if (!p) return null;
    return { kind: "linear", angle: round3((((css - 90) % 360) + 360) % 360), stops: p };
  }
  let cx = 0.5;
  let cy = 0.5;
  const first = args[0]!;
  if (!stopOf(first)) {
    const at = /(?:^|\s)at\s+(-?[\d.]+%)\s+(-?[\d.]+%)$/.exec(first) ?? /(?:^|\s)at\s+(center)$/.exec(first);
    const shape = first.replace(/(?:^|\s)at\s+.*$/, "").trim();
    if (shape && !/^(circle|ellipse)?\s*(farthest-corner)?$/.test(shape)) return null;
    if (/\sat\s/.test(` ${first}`) && !at) return null;
    if (at && at[2]) {
      cx = parseFloat(at[1]!) / 100;
      cy = parseFloat(at[2]) / 100;
    }
    args.shift();
  }
  const stops = args.map(stopOf);
  if (stops.some((s) => !s)) return null;
  const p = placed(stops as Array<{ color: Rgba; pos: number | null }>);
  if (!p) return null;
  return { kind: "radial", cx: round3(cx), cy: round3(cy), stops: p };
}

/** A corner radius in pixels (`16px`, `50%` of the shorter side); null for an elliptical
 *  corner (two radii). */
export function radiusPx(v: string, w: number, h: number): number | null {
  const parts = v.trim().split(/\s+/);
  const one = (p: string) => (p.endsWith("%") ? (parseFloat(p) / 100) * Math.min(w, h) : parseFloat(p) || 0);
  if (parts.length === 2) {
    const a = one(parts[0]!);
    const b = parts[1]!.endsWith("%") ? (parseFloat(parts[1]!) / 100) * h : parseFloat(parts[1]!) || 0;
    if (Math.abs(a - b) > 0.5) return null;
    return a;
  }
  return one(parts[0]!);
}

/** The four borders as one stroke when they are alike (a width, a solid style, a colour);
 *  `"sides"` when they differ but each is solid (drawn as bars); null when one is dashed or
 *  otherwise beyond a solid line. */
export function borderOf(b: readonly CapBorder[]): { w: number; color: Rgba } | "none" | "sides" | null {
  const live = b.filter((s) => s.w > 0 && s.style !== "none" && s.style !== "hidden" && (parseColor(s.color)?.alpha ?? 0) > 0);
  if (!live.length) return "none";
  if (live.some((s) => s.style !== "solid")) return null;
  const c0 = parseColor(live[0]!.color);
  if (!c0) return null;
  if (live.length === 4 && live.every((s) => Math.abs(s.w - live[0]!.w) < 0.01 && s.color === live[0]!.color)) return { w: live[0]!.w, color: c0 };
  return "sides";
}

/** How far a box-shadow or a filter draws beyond the element's box, in pixels. */
export function bleedOf(shadow: string, filter: string): number {
  let out = 0;
  if (shadow && shadow !== "none") {
    for (const layer of splitTop(shadow)) {
      if (/\binset\b/.test(layer)) continue;
      const lens = (layer.replace(/(rgba?|oklab|oklch|color)\([^)]*\)/g, "").match(/-?[\d.]+px/g) ?? []).map((x) => parseFloat(x));
      const [dx = 0, dy = 0, blur = 0, spread = 0] = lens;
      out = Math.max(out, Math.abs(dx) + blur + Math.max(0, spread), Math.abs(dy) + blur + Math.max(0, spread));
    }
  }
  if (filter && filter !== "none") {
    const lens = (filter.match(/-?[\d.]+px/g) ?? []).map((x) => Math.abs(parseFloat(x)));
    out = Math.max(out, lens.length ? lens.reduce((a, b) => a + b, 0) * 1.5 : 24);
  }
  return Math.ceil(out);
}

/** A computed transform that moves the element and nothing else (a translation, or none). */
export function translatesOnly(transform: string): boolean {
  if (!transform || transform === "none") return true;
  const m = /^matrix\(([^)]*)\)$/.exec(transform.trim());
  if (!m) return false;
  const [a, b, c, d] = m[1]!.split(",").map((x) => parseFloat(x));
  return Math.abs(a! - 1) < 1e-4 && Math.abs(b!) < 1e-4 && Math.abs(c!) < 1e-4 && Math.abs(d! - 1) < 1e-4;
}
