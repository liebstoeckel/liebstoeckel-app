import { Component as ReactComponent, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import * as Y from "yjs";
import { MDXProvider } from "@mdx-js/react";
import { MotionGlobalConfig } from "motion/react";
import { mdxComponents } from "@liebstoeckel/components";
import { useTheme } from "@liebstoeckel/plugin-ui";
import type { PluginDef } from "@liebstoeckel/plugin-sdk";
import { ScaledStage, SlideFrame } from "./Stage";
import { Backdrop } from "./backdrop";
import { PersistentProvider } from "./PersistentLayer";
import { StepsProvider } from "./steps";
import { LiveProvider, type LiveContextValue } from "./live/Plugin";
import { normalizeSlides } from "./slides";
import type { DeckProps } from "./Deck";
import { RAIL_EVENT, RAIL_REPORT_EVENT, SLIDE_COUNT, railRequest, type RailReport, type RailSlot } from "./build/capture-protocol";
import { DEFAULT_BRANDS } from "./brandCheck";

// Past any real slide's step count: every <Step> shows, the slide's final state.
const ALL_STEPS = 1e6;
const MAX_SLOTS = 60;

/** The boxes a RAIL_EVENT may carry, checked: anything else is dropped. */
export function railSlots(v: unknown): RailSlot[] {
  if (!Array.isArray(v)) return [];
  const out: RailSlot[] = [];
  const seen = new Set<number>();
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  for (const s of v.slice(0, MAX_SLOTS)) {
    const o = s && typeof s === "object" ? (s as Record<string, unknown>) : null;
    const index = o ? n(o.index) : null;
    const x = o ? n(o.x) : null;
    const y = o ? n(o.y) : null;
    const w = o ? n(o.w) : null;
    const h = o ? n(o.h) : null;
    if (index === null || x === null || y === null || w === null || h === null) continue;
    if (!Number.isInteger(index) || index < 0 || seen.has(index) || w <= 0 || h <= 0) continue;
    seen.add(index);
    out.push({ index, x, y, w, h });
  }
  return out;
}

/** Keeps one slide's failure in its own box. Fast Refresh retries it after an edit. */
class SlotBoundary extends ReactComponent<{ children: ReactNode; onError: () => void; resetKey: unknown }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate(prev: Readonly<{ resetKey: unknown }>) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }
  componentDidCatch(err: Error) {
    // eslint-disable-next-line no-console
    console.error("[liebstoeckel] a slide failed to render in the rail:", err);
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** One slide, still, in its box. Reports when it painted, then stops what keeps
 *  running in it (media, endless animations): a thumbnail does not move or sound. */
function RailSlide({ slot, Component, onPainted, onError }: { slot: RailSlot; Component: ComponentType; onPainted: (index: number, ms: number) => void; onError: (index: number) => void }) {
  const [t0] = useState(() => performance.now());
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let r2 = 0;
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => {
        quiet(box.current);
        onPainted(slot.index, performance.now() - t0);
      });
    });
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
    };
    // Once per mount: a hot update re-renders in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // After any render (a hot update), media that came back stays silent.
  useEffect(() => quiet(box.current));
  return (
    <div ref={box} data-rail-slot={slot.index} style={{ position: "absolute", left: slot.x, top: slot.y, width: slot.w, height: slot.h, overflow: "hidden" }}>
      <ScaledStage className="absolute inset-0">
        <div className="absolute inset-0 bg-bg">
          <PersistentProvider>
            <Backdrop still slide={slot.index} />
            <SlideFrame>
              <SlotBoundary resetKey={Component} onError={() => onError(slot.index)}>
                <StepsProvider step={ALL_STEPS} slideIndex={slot.index}>
                  <Component />
                </StepsProvider>
              </SlotBoundary>
            </SlideFrame>
          </PersistentProvider>
        </div>
      </ScaledStage>
    </div>
  );
}

/** Media muted and paused, endless animations stopped, inside a box. */
function quiet(el: HTMLElement | null): void {
  if (!el) return;
  for (const m of el.querySelectorAll<HTMLMediaElement>("video, audio")) {
    m.muted = true;
    m.autoplay = false;
    if (!m.paused) m.pause();
  }
  const anims = typeof el.getAnimations === "function" ? el.getAnimations({ subtree: true }) : [];
  for (const a of anims) {
    const end = a.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && !Number.isFinite(end)) a.pause();
  }
}

/** The hosted editor's slide rail: several slides at once, each still at its final
 *  step in the box it was given, nothing else. Slides without a box are not
 *  rendered (the rail asks for the ones in view). No live connection, no nav,
 *  plugins show their fallback, entrance animations end at once. */
export function RailView({ slides, brands = DEFAULT_BRANDS, plugins = [] }: DeckProps) {
  const norm = useMemo(() => normalizeSlides(slides), [slides]);
  const [slots, setSlots] = useState<RailSlot[]>(() => {
    // Before any slide mounts: Motion animations finish where they would end.
    MotionGlobalConfig.skipAnimations = true;
    return railSlots(railRequest()?.slots);
  });
  const theme = useTheme();
  const doc = useMemo(() => new Y.Doc(), []);
  const liveValue = useMemo<LiveContextValue>(
    () => ({
      live: false,
      role: "presenter",
      participant: "rail",
      doc,
      theme,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      plugins: Object.fromEntries(plugins.map((p) => [p.id, p])) as Record<string, PluginDef<any>>,
    }),
    [doc, theme, plugins],
  );

  useEffect(() => {
    document.body.dataset.brand = brands[0];
    // The page shows through between the boxes.
    for (const el of [document.documentElement, document.body]) el.style.setProperty("background", "transparent", "important");
  }, [brands]);

  // Reports, batched per frame.
  const pending = useRef<RailReport>({ count: norm.length, painted: [], failed: [] });
  const timer = useRef(0);
  const report = (change: (r: RailReport) => void) => {
    change(pending.current);
    if (timer.current) return;
    timer.current = requestAnimationFrame(() => {
      timer.current = 0;
      const r = pending.current;
      pending.current = { count: r.count, painted: [], failed: [] };
      window.dispatchEvent(new CustomEvent(RAIL_REPORT_EVENT, { detail: r }));
    });
  };
  useEffect(() => {
    (globalThis as Record<string, unknown>)[SLIDE_COUNT] = norm.length;
    report((r) => {
      r.count = norm.length;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [norm.length]);
  useEffect(() => {
    const on = (e: Event) => setSlots(railSlots((e as CustomEvent<unknown>).detail));
    window.addEventListener(RAIL_EVENT, on);
    return () => {
      window.removeEventListener(RAIL_EVENT, on);
      // StrictMode runs this cleanup between two mounts: the report must still go.
      if (timer.current) cancelAnimationFrame(timer.current);
      timer.current = 0;
    };
  }, []);

  const onPainted = (index: number, ms: number) => report((r) => void r.painted.push({ index, ms: Math.round(ms) }));
  const onError = (index: number) => report((r) => void r.failed.push(index));

  return (
    <LiveProvider value={liveValue}>
      <MDXProvider components={mdxComponents}>
        {slots.map((slot) => {
          const C = norm[slot.index]?.Component;
          return C ? <RailSlide key={slot.index} slot={slot} Component={C} onPainted={onPainted} onError={onError} /> : null;
        })}
      </MDXProvider>
    </LiveProvider>
  );
}
