import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

// A chart drawn at its own size (a registry chart takes `width` and `height` props and
// draws an svg of exactly that size) inside a frame sized by hand: when the frame is
// narrower (or, with a height of its own, lower) than the chart, the chart is scaled
// down to fit it instead of being cut off at the frame's edge. The chart's props stay
// as written; only what shows is scaled, so the built deck, its thumbnails and the
// editor all show the same fitted chart.

/** How far content of `natural` size is scaled to fit `room` (its height only when the
 *  frame has one of its own): never up, 1 when it fits. */
export function fitScale(natural: { w: number; h: number }, room: { w: number; h: number | null }): number {
  if (!(natural.w > 0) || !(natural.h > 0)) return 1;
  let s = 1;
  if (room.w > 0 && natural.w > room.w) s = room.w / natural.w;
  if (room.h !== null && room.h > 0 && natural.h > room.h) s = Math.min(s, room.h / natural.h);
  // A pixel's difference is the layout rounding, no reason to scale.
  if (s > 0.995) return 1;
  return Math.max(0.05, Math.round(s * 1000) / 1000);
}

type Fit = { s: number; w: number; h: number };

/** Its children at their own size, scaled down to fit the content box of the element
 *  around it. Before it has measured (and wherever it fits) it lays them out as they are. */
export function FitToFrame({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<Fit | null>(null);
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    const box = o?.parentElement;
    if (!o || !i || !box || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const cs = getComputedStyle(box);
      const px = (v: string) => parseFloat(v) || 0;
      const roomW = box.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight);
      // Only a height the frame is given bounds the chart; otherwise the frame grows with it.
      const roomH = box.style.height ? box.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom) : null;
      const w = i.offsetWidth;
      const h = i.offsetHeight;
      const s = fitScale({ w, h }, { w: roomW, h: roomH });
      setFit((prev) => (s === 1 ? null : prev && prev.s === s && prev.w === w && prev.h === h ? prev : { s, w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    ro.observe(i);
    return () => ro.disconnect();
  }, []);
  // The outer box takes the scaled size, so the frame closes up around the fitted chart.
  const outerStyle: CSSProperties = fit ? { position: "relative", flex: "none", width: fit.w * fit.s, height: fit.h * fit.s } : { flex: "none" };
  const innerStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "center", width: "max-content", ...(fit ? { position: "absolute", left: 0, top: 0, transform: `scale(${fit.s})`, transformOrigin: "0 0" } : {}) };
  return (
    <div ref={outer} style={outerStyle}>
      <div ref={inner} style={innerStyle}>
        {children}
      </div>
    </div>
  );
}
