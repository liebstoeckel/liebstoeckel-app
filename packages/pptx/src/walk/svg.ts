// Simple SVG primitives as the format's own geometry: a rect, circle, ellipse, line,
// polyline, polygon or path becomes one path of moves, lines, cubic curves and closes, taken
// through the element's transform to the slide, and written as a custom geometry. Arcs and
// quadratic curves become cubic ones (the same curve for a quadratic, a close fit for an arc).

export type Cmd = { op: "M" | "L"; p: [number, number] } | { op: "C"; p: [number, number, number, number, number, number] } | { op: "Z" };

const NUM = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

/** Tokens of a path's data: commands and numbers in order. */
function tokens(d: string): Array<string | number> {
  const out: Array<string | number> = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/g;
  for (const m of d.matchAll(re)) out.push(m[1] ?? Number(m[2]));
  return out;
}

/** An arc (SVG's endpoint form) as cubic curves (each at most a quarter turn). */
function arcToCubics(x1: number, y1: number, rx: number, ry: number, phi: number, large: boolean, sweep: boolean, x2: number, y2: number): Array<[number, number, number, number, number, number]> {
  if (rx === 0 || ry === 0) return [[x1, y1, x2, y2, x2, y2]];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const xp = cos * dx + sin * dy;
  const yp = -sin * dx + cos * dy;
  const lambda = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const sign = large === sweep ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  const co = sign * Math.sqrt(Math.max(0, num / (rx * rx * yp * yp + ry * ry * xp * xp)));
  const cxp = (co * rx * yp) / ry;
  const cyp = (-co * ry * xp) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const t1 = angle(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dt = angle((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2)));
  const step = dt / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const out: Array<[number, number, number, number, number, number]> = [];
  const pt = (t: number): [number, number] => [cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos];
  const dpt = (t: number): [number, number] => [-rx * Math.sin(t) * cos - ry * Math.cos(t) * sin, -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos];
  for (let i = 0; i < n; i++) {
    const a = t1 + i * step;
    const b = a + step;
    const [ax, ay] = pt(a);
    const [bx, by] = pt(b);
    const [dax, day] = dpt(a);
    const [dbx, dby] = dpt(b);
    out.push([ax + k * dax, ay + k * day, bx - k * dbx, by - k * dby, bx, by]);
  }
  return out;
}

/** A path's data as absolute moves, lines, cubic curves and closes; null when it cannot be read. */
export function parsePath(d: string): Cmd[] | null {
  const t = tokens(d);
  const out: Cmd[] = [];
  let i = 0;
  let cmd = "";
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let lastC: [number, number] | null = null; // the last cubic's second control point
  let lastQ: [number, number] | null = null;
  const n = () => {
    const v = t[i++];
    if (typeof v !== "number") throw new Error("number expected");
    return v;
  };
  try {
    while (i < t.length) {
      if (typeof t[i] === "string") cmd = t[i++] as string;
      else if (!cmd) return null;
      const rel = cmd === cmd.toLowerCase();
      const C = cmd.toUpperCase();
      const ox = rel ? x : 0;
      const oy = rel ? y : 0;
      if (C !== "C" && C !== "S") lastC = null;
      if (C !== "Q" && C !== "T") lastQ = null;
      switch (C) {
        case "M":
          x = ox + n();
          y = oy + n();
          sx = x;
          sy = y;
          out.push({ op: "M", p: [x, y] });
          cmd = rel ? "l" : "L"; // further pairs are lines
          break;
        case "L":
          x = ox + n();
          y = oy + n();
          out.push({ op: "L", p: [x, y] });
          break;
        case "H":
          x = ox + n();
          out.push({ op: "L", p: [x, y] });
          break;
        case "V":
          y = oy + n();
          out.push({ op: "L", p: [x, y] });
          break;
        case "C": {
          const p: [number, number, number, number, number, number] = [ox + n(), oy + n(), ox + n(), oy + n(), ox + n(), oy + n()];
          out.push({ op: "C", p });
          lastC = [p[2], p[3]];
          x = p[4];
          y = p[5];
          break;
        }
        case "S": {
          const c1: [number, number] = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y];
          const p: [number, number, number, number, number, number] = [c1[0], c1[1], ox + n(), oy + n(), ox + n(), oy + n()];
          out.push({ op: "C", p });
          lastC = [p[2], p[3]];
          x = p[4];
          y = p[5];
          break;
        }
        case "Q":
        case "T": {
          const q: [number, number] = C === "Q" ? [ox + n(), oy + n()] : lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y];
          const ex = ox + n();
          const ey = oy + n();
          out.push({ op: "C", p: [x + (2 / 3) * (q[0] - x), y + (2 / 3) * (q[1] - y), ex + (2 / 3) * (q[0] - ex), ey + (2 / 3) * (q[1] - ey), ex, ey] });
          lastQ = q;
          x = ex;
          y = ey;
          break;
        }
        case "A": {
          const rx = n();
          const ry = n();
          const rot = (n() * Math.PI) / 180;
          const large = n() !== 0;
          const sweep = n() !== 0;
          const ex = ox + n();
          const ey = oy + n();
          for (const p of arcToCubics(x, y, rx, ry, rot, large, sweep, ex, ey)) out.push({ op: "C", p });
          x = ex;
          y = ey;
          break;
        }
        case "Z":
          out.push({ op: "Z" });
          x = sx;
          y = sy;
          break;
        default:
          return null;
      }
    }
  } catch {
    return null;
  }
  return out;
}

const K = 0.5522847498; // a quarter circle's control distance

/** An ellipse as four cubic curves. */
function ellipse(cx: number, cy: number, rx: number, ry: number): Cmd[] {
  return [
    { op: "M", p: [cx + rx, cy] },
    { op: "C", p: [cx + rx, cy + K * ry, cx + K * rx, cy + ry, cx, cy + ry] },
    { op: "C", p: [cx - K * rx, cy + ry, cx - rx, cy + K * ry, cx - rx, cy] },
    { op: "C", p: [cx - rx, cy - K * ry, cx - K * rx, cy - ry, cx, cy - ry] },
    { op: "C", p: [cx + K * rx, cy - ry, cx + rx, cy - K * ry, cx + rx, cy] },
    { op: "Z" },
  ];
}

const f = (a: Record<string, string>, k: string, d = 0) => {
  const v = parseFloat(a[k] ?? "");
  return Number.isFinite(v) ? v : d;
};

/** An SVG primitive's outline in its own units; null for one beyond the simple set. */
export function primitive(tag: string, a: Record<string, string>): Cmd[] | null {
  switch (tag) {
    case "path":
      return a.d ? parsePath(a.d) : null;
    case "rect": {
      const x = f(a, "x");
      const y = f(a, "y");
      const w = f(a, "width");
      const h = f(a, "height");
      if (w <= 0 || h <= 0) return null;
      const rx = Math.min(w / 2, a.rx !== undefined ? f(a, "rx") : f(a, "ry"));
      const ry = Math.min(h / 2, a.ry !== undefined ? f(a, "ry") : rx);
      if (rx <= 0 || ry <= 0) return [{ op: "M", p: [x, y] }, { op: "L", p: [x + w, y] }, { op: "L", p: [x + w, y + h] }, { op: "L", p: [x, y + h] }, { op: "Z" }];
      return [
        { op: "M", p: [x + rx, y] },
        { op: "L", p: [x + w - rx, y] },
        { op: "C", p: [x + w - rx + K * rx, y, x + w, y + ry - K * ry, x + w, y + ry] },
        { op: "L", p: [x + w, y + h - ry] },
        { op: "C", p: [x + w, y + h - ry + K * ry, x + w - rx + K * rx, y + h, x + w - rx, y + h] },
        { op: "L", p: [x + rx, y + h] },
        { op: "C", p: [x + rx - K * rx, y + h, x, y + h - ry + K * ry, x, y + h - ry] },
        { op: "L", p: [x, y + ry] },
        { op: "C", p: [x, y + ry - K * ry, x + rx - K * rx, y, x + rx, y] },
        { op: "Z" },
      ];
    }
    case "circle": {
      const r = f(a, "r");
      return r > 0 ? ellipse(f(a, "cx"), f(a, "cy"), r, r) : null;
    }
    case "ellipse": {
      const rx = f(a, "rx");
      const ry = f(a, "ry");
      return rx > 0 && ry > 0 ? ellipse(f(a, "cx"), f(a, "cy"), rx, ry) : null;
    }
    case "line":
      return [{ op: "M", p: [f(a, "x1"), f(a, "y1")] }, { op: "L", p: [f(a, "x2"), f(a, "y2")] }];
    case "polyline":
    case "polygon": {
      const v = (a.points ?? "").match(NUM)?.map(Number) ?? [];
      if (v.length < 4) return null;
      const out: Cmd[] = [];
      for (let k = 0; k + 1 < v.length; k += 2) out.push({ op: k ? "L" : "M", p: [v[k]!, v[k + 1]!] });
      if (tag === "polygon") out.push({ op: "Z" });
      return out;
    }
  }
  return null;
}

/** Commands taken through an affine transform (a, b, c, d, e, f). */
export function transform(cmds: readonly Cmd[], m: readonly number[]): Cmd[] {
  const [a, b, c, d, e, f2] = m as [number, number, number, number, number, number];
  const pt = (x: number, y: number): [number, number] => [a * x + c * y + e, b * x + d * y + f2];
  return cmds.map((k) => {
    if (k.op === "Z") return k;
    if (k.op === "C") {
      const [x1, y1] = pt(k.p[0], k.p[1]);
      const [x2, y2] = pt(k.p[2], k.p[3]);
      const [x, y] = pt(k.p[4], k.p[5]);
      return { op: "C", p: [x1, y1, x2, y2, x, y] };
    }
    return { op: k.op, p: pt(k.p[0], k.p[1]) };
  });
}

/** The box around every point of the commands (control points too). */
export function bounds(cmds: readonly Cmd[]): { x: number; y: number; w: number; h: number } {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const k of cmds) {
    if (k.op === "Z") continue;
    for (let i = 0; i < k.p.length; i += 2) {
      xs.push(k.p[i]!);
      ys.push(k.p[i + 1]!);
    }
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** How much a transform scales a length (the square root of its determinant's size). */
export const scaleOf = (m: readonly number[]): number => Math.sqrt(Math.abs(m[0]! * m[3]! - m[1]! * m[2]!));
