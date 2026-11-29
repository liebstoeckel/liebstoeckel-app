import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import * as Y from "yjs";
import { MDXProvider } from "@mdx-js/react";
import { mdxComponents } from "@liebstoeckel/components";
import { useDeckSync } from "./useDeckSync";
import { useDeckNav, useTouchNav } from "./nav";
import { useLive } from "./live/Plugin";
import { PresenterPanel } from "./live/presenterPanel";
import { BreakoutAllowedContext } from "./live/breakout";
import { useLiveDeck } from "./live/deckIndex";
import { linkWithToken } from "./live/links";
import { detectLive } from "./live/detect";
import { resolveStep, type StepPos } from "./delivery";
import { StepsProvider } from "./steps";
import { ScaledStage, SlideFrame } from "./Stage";
import { Backdrop } from "./backdrop";
import { PresenterShare } from "./QrOverlay";
import { AudienceCountPill } from "./JoinCard";
import { PersistentProvider } from "./PersistentLayer";
import { useCoarsePointer } from "./useCoarsePointer";
import { firstShown, lastShown, normalizeSlides, shownNeighbor, skippedSlides } from "./slides";
import type { DeckProps } from "./Deck";
import { AudienceRefusingNotice, LiveStatusBadge } from "./live/status";
import { useLegalLinks } from "./live/legal";
import { DEFAULT_BRANDS } from "./brandCheck";

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

type WakeLockNav = Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } };

/** Hold a screen Wake Lock while `on`, a phone used as a remote shouldn't sleep
 *  mid-talk. Best-effort (browser/permission dependent); re-acquires when the tab
 *  returns to the foreground (locks drop on hide). */
function useWakeLock(on: boolean) {
  useEffect(() => {
    const nav = typeof navigator !== "undefined" ? (navigator as WakeLockNav) : undefined;
    if (!on || !nav?.wakeLock) return;
    let sentinel: { release(): Promise<void> } | null = null;
    let cancelled = false;
    const acquire = () =>
      nav
        .wakeLock!.request("screen")
        .then((s) => {
          if (cancelled) void s.release().catch(() => {});
          else sentinel = s;
        })
        .catch(() => {});
    void acquire();
    const onVis = () => {
      if (document.visibilityState === "visible") void acquire();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      void sentinel?.release().catch(() => {});
    };
  }, [on]);
}

const fmtElapsed = (delta: number) => {
  const s = Math.max(0, Math.floor(delta / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

type TimerCell = { at: number; epoch: number };

/** The shared talk-timer start, the **conflict-free** way: each presenter
 *  writes its OWN cell (keyed by `doc.clientID`) so two clients never contend for one
 *  key, no LWW tie-break, no timing race. The start is a deterministic reduce over
 *  the map: the MIN `at` within the highest `epoch`. Reset bumps the epoch (a higher
 *  epoch wins), so it propagates to every device. Each device computes elapsed itself
 *  (sub-second clock skew). Only drivers write; standalone → per-window fallback doc. */
function usePresenterStart(doc: Y.Doc, canWrite: boolean): { startedAt: number; reset: () => void } {
  const map = useMemo(() => doc.getMap("timer") as Y.Map<TimerCell>, [doc]);
  const key = String(doc.clientID);

  const reduce = useCallback((): { start?: number; epoch: number } => {
    let epoch = -1;
    let start: number | undefined;
    map.forEach((v) => {
      if (!v || typeof v.at !== "number") return;
      const e = typeof v.epoch === "number" ? v.epoch : 0;
      if (e > epoch) {
        epoch = e;
        start = v.at;
      } else if (e === epoch && v.at < (start ?? Infinity)) {
        start = v.at;
      }
    });
    return { start, epoch: Math.max(0, epoch) };
  }, [map]);

  const [startedAt, setStartedAt] = useState<number | undefined>(() => reduce().start);

  useEffect(() => {
    const apply = () => setStartedAt(reduce().start);
    map.observe(apply);
    apply();
    // claim our own cell at the current epoch, only we ever write this key
    if (canWrite && !map.has(key)) map.set(key, { at: Date.now(), epoch: reduce().epoch });
    return () => map.unobserve(apply);
  }, [map, key, canWrite, reduce]);

  const reset = useCallback(() => {
    if (canWrite) map.set(key, { at: Date.now(), epoch: reduce().epoch + 1 });
  }, [map, key, canWrite, reduce]);

  return { startedAt: startedAt ?? Date.now(), reset };
}

function Label({ children, dot }: { children: ReactNode; dot?: boolean }) {
  return (
    <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.3em] text-muted">
      {dot && <span className="h-1.5 w-1.5 animate-pulse motion-reduce:animate-none rounded-full bg-primary shadow-[0_0_8px_var(--brand-primary)]" />}
      {children}
    </div>
  );
}

// Fills its parent box; ScaledStage letterboxes the 16:9 slide inside. The PARENT
// decides the size, so previews shrink to fit available height (never push the
// notes off-screen). Rendered live (not a thumbnail), the presenter's current/next
// previews are only two slides, so this stays cheap while staying pixel-crisp and
// reflecting live plugin state, unlike the static build-time thumbnails.
function Thumb({
  Component,
  slide,
  interactive = true,
  reveal,
  testId,
}: {
  Component?: ComponentType;
  /** The previewed slide's index, for the backdrop (defaults to `reveal.slideIndex`). */
  slide?: number;
  interactive?: boolean;
  /** A stable hook for tests, set on the on-screen previews only, so the hidden
   *  measuring copy below never counts as a preview. */
  testId?: string;
  /** Render this preview inside a StepsProvider so it shows the same reveal state
   *  the audience sees. Reporting the count is NOT done here, see SlideMeasure. */
  reveal?: { step: StepPos; slideIndex: number; onTotal?: (slideIndex: number, total: number) => void };
}) {
  const body = Component ? <Component /> : null;
  return (
    <div
      data-testid={testId}
      className={`relative h-full w-full overflow-hidden rounded-2xl border border-border bg-bg shadow-[0_20px_60px_-20px_rgba(0,0,0,0.8)] ${interactive ? "" : "pointer-events-none"}`}
    >
      <MDXProvider components={mdxComponents}>
        <PersistentProvider>
          <BreakoutAllowedContext.Provider value={false}>
            <ScaledStage className="absolute inset-0">
              <Backdrop still slide={slide ?? reveal?.slideIndex} />
              <SlideFrame>
                {reveal ? (
                  <StepsProvider step={reveal.step} slideIndex={reveal.slideIndex} onTotal={reveal.onTotal}>
                    {body}
                  </StepsProvider>
                ) : (
                  body
                )}
              </SlideFrame>
            </ScaledStage>
          </BreakoutAllowedContext.Provider>
        </PersistentProvider>
      </MDXProvider>
    </div>
  );
}

// The presenter's reveal-count reporter, and the ONLY one.
//
// The presenter window is a full driver (keyboard, index, step, ending the deck)
// but renders no Deck, so unless it measures the slide itself nothing writes
// `total` and a backward move can never resolve its sentinel. Measuring from a
// *preview* is not enough: previews come and go with the layout (focus mode drops
// the current one, the phone layout never had one), and each of those is the same
// bug again. So this renders the current slide once, unconditionally, purely to
// count it, display:none so it costs no paint. It is the invariant "whatever
// drives the deck can measure it", made independent of what is on screen.
function SlideMeasure({
  Component,
  slideIndex,
  step,
  onTotal,
}: {
  Component?: ComponentType;
  slideIndex: number;
  step: StepPos;
  onTotal: (slideIndex: number, total: number) => void;
}) {
  return (
    <div className="hidden" aria-hidden>
      <Thumb Component={Component} interactive={false} reveal={{ step, slideIndex, onTotal }} />
    </div>
  );
}

// Prominent step/reveal progress, readable from a distance. Makes it obvious why
// the slide isn't advancing yet: there are still reveals left on this slide.
function StepIndicator({
  step,
  total,
  ended,
  atEnd,
}: {
  step: number;
  total: number;
  ended: boolean;
  atEnd: boolean;
}) {
  const revealing = step < total;
  const remaining = total - step;
  return (
    <div
      className={`flex shrink-0 flex-col gap-2 rounded-xl border px-4 py-3 transition-colors ${
        revealing ? "border-accent/60 bg-accent/10" : "border-border bg-surface/30"
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <span
          className={`flex items-center gap-2 font-mono text-sm font-semibold uppercase tracking-[0.18em] ${
            revealing ? "text-accent" : "text-muted"
          }`}
        >
          {revealing && <span className="h-2 w-2 animate-pulse motion-reduce:animate-none rounded-full bg-accent shadow-[0_0_8px_var(--brand-accent)]" />}
          {revealing ? "Revealing steps" : "All steps shown"}
        </span>
        <span className="font-mono text-2xl font-semibold tabular-nums text-text">
          {step}
          <span className="text-muted">/{total}</span>
        </span>
      </div>
      {/* segmented bar, one segment per step, filled up to the current reveal */}
      <div aria-hidden className="flex gap-1.5">
        {Array.from({ length: total }).map((_, i) => (
          <span
            key={i}
            className={`h-2.5 flex-1 rounded-full transition-colors ${i < step ? "bg-accent" : "bg-border"}`}
          />
        ))}
      </div>
      <span className="font-mono text-xs tracking-wide text-muted">
        {ended
          ? "The deck has ended, ← goes back into the last slide"
          : revealing
            ? `${remaining} more ${remaining === 1 ? "reveal" : "reveals"}, then Next advances the slide`
            : atEnd
              ? "Last slide, Next ends the deck"
              : "Next advances to the following slide"}
      </span>
    </div>
  );
}

export function PresenterView({ slides, brands = DEFAULT_BRANDS, title = "liebstoeckel" }: DeckProps) {
  const norm = useMemo(() => normalizeSlides(slides), [slides]);
  // Same controller selection as the Deck: shared doc when live, else BroadcastChannel.
  const liveCtx = useLive();
  const live = !!liveCtx?.live;
  const fallbackDoc = useMemo(() => new Y.Doc(), []);
  // Slides presenting steps over: Next passes them, and "next up" is the one after.
  const skipped = useMemo(() => skippedSlides(norm), [norm]);
  const sync = useDeckSync(norm.length, skipped);
  const liveDeck = useLiveDeck(liveCtx?.doc ?? fallbackDoc, norm.length, liveCtx?.role !== "viewer", skipped);
  const ctrl = live ? liveDeck : sync;
  const { index, step: rawStep, total, ended, setIndex, setEnded, next, prev } = ctrl;
  // The presenter's own counters resolve the reveal position themselves. STEP_ALL
  // means "fully revealed", so even while `total` still describes the slide we just
  // left this reads as a filled bar rather than a wrong number.
  const step = resolveStep(rawStep, total);
  // The current-slide preview measures the slide and reports its reveal count, the
  // same contract Deck has. Gated by the current index so a preview left over from a
  // slide we have moved off cannot clobber the entering slide's count.
  const indexRef = useRef(index);
  indexRef.current = index;
  const onTotal = useCallback(
    (slideIndex: number, n: number) => {
      if (slideIndex === indexRef.current) ctrl.setTotal(n, slideIndex);
    },
    [ctrl],
  );

  // The share screen (Q / the header button), live only. The viewer link is injected.
  // The presenter link, for driving from a phone, is built from the token this window
  // was started with (the address bar does not hold it) and stays hidden behind an
  // explicit reveal in the share screen, so a projected or shared screen never shows it.
  const [share, setShare] = useState(false);
  // The host's legal links sit on the share screen, which opens once the session is up.
  const legal = useLegalLinks(live);
  const presenterUrl = useMemo(() => {
    const info = detectLive();
    return typeof location !== "undefined" && info?.role === "presenter" ? linkWithToken(location.href, info.token) : undefined;
  }, []);
  // Nothing left to advance to: last slide AND all reveals shown (a remaining reveal
  // still makes Next a "Reveal →"). Symmetric for Prev at the very start.
  const nextIndex = shownNeighbor(skipped, index, 1);
  const atEnd = nextIndex === null && step >= total;
  const atStart = shownNeighbor(skipped, index, -1) === null && step <= 0;
  // The forward control finishes the deck before it goes inert, so the presenter can
  // put the audience on the end card from here instead of the run just stopping.
  const advanceLabel = ended ? "Ended" : atEnd ? "End →" : step < total ? "Reveal →" : "Next →";
  // The same words without the arrow glyph, which a screen reader would read out.
  const advanceName = ended ? "Deck ended" : atEnd ? "End the deck" : step < total ? "Reveal next step" : "Next slide";
  // Advancing past the last reveal ends the deck rather than calling next(), which
  // would clamp the index back onto the last slide and replay its reveals. `ended`
  // is shared state, so this is what puts the AUDIENCE on the end card: driving
  // from here has to be able to finish the deck, not just refuse to go further.
  const advance = useCallback(() => {
    if (ended) return;
    if (atEnd) setEnded(true);
    else next();
  }, [atEnd, ended, next, setEnded]);
  // Symmetrically, Back leaves the end screen before it resumes stepping, so the
  // last slide is where you land rather than the one before it.
  const retreat = useCallback(() => {
    if (ended) setEnded(false);
    else prev();
  }, [ended, prev, setEnded]);
  useDeckNav({
    count: norm.length,
    first: firstShown(skipped),
    last: lastShown(skipped),
    setIndex,
    onNext: advance,
    onPrev: retreat,
    onQr: live ? () => setShare((v) => !v) : undefined,
  });
  useTouchNav({ enabled: true, onNext: advance, onPrev: retreat });
  const now = useNow();
  // Talk timer: the START is shared via the doc (conflict-free per-client
  // cells) so every presenter surface agrees; standalone falls back to the
  // per-window doc. Only drivers write.
  const timerDoc = liveCtx?.doc ?? fallbackDoc;
  const canWriteTimer = !live || liveCtx?.role !== "viewer";
  const { startedAt, reset: resetTimer } = usePresenterStart(timerDoc, canWriteTimer);

  // Phone presenter: a notes-first confidence monitor + remote. Keep the
  // screen awake, and offer a way back to the audience deck (drop the #presenter
  // hash and Present switches back to the Deck).
  const coarse = useCoarsePointer();
  useWakeLock(coarse);
  const backToSlides = () => {
    if (typeof location === "undefined") return;
    location.hash = "";
    // No bare "#" left in the address.
    history.replaceState(history.state, "", location.pathname + location.search);
  };

  // Focus mode: full-bleed the active pane (notes / a plugin console),
  // hiding the slide previews. Nav + timer + the tab strip stay pinned. `z` toggles,
  // `Esc` restores; both guard against firing while typing in a console input.
  const [focused, setFocused] = useState(false);
  const toggleFocus = useCallback(() => setFocused((v) => !v), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const editable = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (e.key === "Escape" && focused) {
        setFocused(false);
        return;
      }
      // Ctrl/Cmd+Z and Alt+Z are an editor's undo, never focus mode.
      if (e.key === "z" && !editable && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleFocus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused, toggleFocus]);

  useEffect(() => {
    document.body.dataset.brand = brands[0];
  }, [brands]);

  const Current = norm[index]?.Component;
  const Next = nextIndex === null ? undefined : norm[nextIndex]?.Component;
  // Slides between this one and the next that presenting steps over, named so the
  // jump in the numbers is no surprise.
  const passing = nextIndex === null ? [] : skipped.map((sk, i) => (sk && i > index && i < nextIndex ? i + 1 : 0)).filter(Boolean);
  const skipNote = passing.length === 0 ? "" : passing.length === 1 ? `, skips slide ${passing[0]}` : `, skips slides ${passing.join(", ")}`;
  const notes = norm[index]?.notes;
  const wall = new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const elapsed = fmtElapsed(now - startedAt);
  const count = norm.length;
  const noNotes = <span className="text-muted">No notes for this slide.</span>;
  const shareOverlay = (
    <PresenterShare open={share} viewerUrl={liveCtx?.viewerUrl} presenterUrl={presenterUrl} legal={legal} onClose={() => setShare(false)} />
  );

  // ── Mobile: notes-first stack ───────────────────────────────────
  // Notes dominate; a compact next+reveal peek; big thumb-zone Prev/Next. Vertical
  // scroll moves the notes, horizontal swipe (useTouchNav) changes slides, the two
  // axes don't collide, so notes scroll can't misfire a slide change.
  if (coarse) {
    return (
      <main
        aria-label="Presenter view"
        data-pi-chrome
        data-pi-focus-home
        tabIndex={-1}
        className="flex h-dvh w-screen flex-col bg-bg font-body text-text outline-none"
      >
        <SlideMeasure Component={Current} slideIndex={index} step={rawStep} onTotal={onTotal} />
        {shareOverlay}
        {/* 1 · slim status bar */}
        <div
          className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2"
          style={{ paddingTop: "calc(0.5rem + env(safe-area-inset-top))" }}
        >
          <button onClick={backToSlides} aria-label="Back to slides" className="font-mono text-xs uppercase tracking-wider text-muted transition active:text-text">
            ‹ slides
          </button>
          <span className="font-mono text-sm tabular-nums text-text">
            {String(index + 1).padStart(2, "0")} / {String(count).padStart(2, "0")}
          </span>
          <div className="flex items-center gap-3">
            <button onClick={resetTimer} aria-label="Reset timer" className="font-mono text-sm tabular-nums text-primary">
              {elapsed}
            </button>
            {live && (
              <button onClick={() => setShare((v) => !v)} aria-label="Share session links" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border text-muted transition active:text-accent">
                <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" rx="1" />
                  <rect x="14" y="3" width="7" height="7" rx="1" />
                  <rect x="3" y="14" width="7" height="7" rx="1" />
                  <path d="M14 14h3M20 14v3M14 20h3M20 20h.01M17 17v.01" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* 2 · dominant region: notes (default) + one tab per plugin console,
            with a maximize toggle */}
        <PresenterPanel variant="mobile" notes={notes ?? noNotes} focused={focused} onToggleFocus={toggleFocus} />

        {/* 3 · compact next + reveal peek, reclaimed by focus mode */}
        {!focused && (
        <div className="flex shrink-0 items-center gap-3 border-t border-border px-4 py-2">
          <div className="h-12 w-[5.5rem] shrink-0 opacity-80">
            {Next ? <div aria-hidden className="h-full w-full"><Thumb Component={Next} slide={nextIndex ?? index + 1} interactive={false} testId="presenter-preview-next" /></div> : <div className="h-full w-full rounded-md border border-dashed border-border" />}
          </div>
          <div className="min-w-0 flex-1 font-mono text-[11px]">
            <div className="uppercase tracking-[0.2em] text-muted">
              {ended ? "deck ended" : Next ? `next up${skipNote}` : "end of deck"}
            </div>
            {ended ? (
              <div className="text-accent">the audience sees the end card, ← goes back in</div>
            ) : (
              total > 0 && (
                <div className={step < total ? "text-accent" : "text-muted"}>
                  {step < total
                    ? `revealing ${step} / ${total}, Next reveals`
                    : atEnd
                      ? "Next → ends the deck"
                      : "Next → following slide"}
                </div>
              )
            )}
          </div>
        </div>
        )}

        {/* 4 · thumb-zone controls */}
        <div
          className="flex shrink-0 items-stretch gap-3 px-4 pt-2"
          style={{ paddingBottom: "calc(0.85rem + env(safe-area-inset-bottom))" }}
        >
          <button
            onClick={retreat}
            disabled={atStart && !ended}
            aria-label="Previous"
            className="flex-1 rounded-xl border border-border py-4 font-mono text-lg text-muted transition active:border-text active:text-text disabled:opacity-40"
          >
            ←
          </button>
          <button
            onClick={advance}
            disabled={ended}
            aria-label={advanceName}
            className="flex-[2.4] rounded-xl bg-primary py-4 font-mono text-base font-semibold uppercase tracking-widest text-on-primary transition active:brightness-110 disabled:opacity-40"
          >
            {advanceLabel}
          </button>
        </div>
      </main>
    );
  }

  // ── Desktop: two-column confidence monitor ──────────────────────────────────
  // Prev/Next, reused in the current column (normal) and pinned under the panel
  // (focus mode) so navigation is never hidden.
  const navRow = (
    <div className="flex shrink-0 items-center gap-3">
      <button
        onClick={retreat}
        disabled={atStart && !ended}
        aria-label="Previous"
        className="flex-1 rounded-xl border border-border py-3 font-mono text-sm uppercase tracking-widest text-muted transition hover:border-text hover:text-text disabled:opacity-40 disabled:hover:border-border disabled:hover:text-muted"
      >
        ← Prev
      </button>
      <button
        onClick={advance}
        disabled={ended}
        aria-label={advanceName}
        className="flex-[2] rounded-xl bg-primary py-3 font-mono text-sm font-semibold uppercase tracking-widest text-on-primary transition hover:brightness-110 disabled:opacity-40 disabled:hover:brightness-100"
      >
        {advanceLabel}
      </button>
    </div>
  );
  return (
    <div data-pi-chrome className="flex h-screen w-screen flex-col bg-bg font-body text-text">
      <SlideMeasure Component={Current} slideIndex={index} step={rawStep} onTotal={onTotal} />
      {/* top bar */}
      <header className="flex items-center justify-between border-b border-border px-4 py-3 lg:px-8 lg:py-4">
        <div className="flex items-baseline gap-3">
          <span className="font-heading text-xl font-semibold tracking-tight text-text lg:text-2xl">{title}</span>
          <span className="hidden font-mono text-[11px] uppercase tracking-[0.3em] text-muted sm:inline">presenter</span>
        </div>
        <div className="flex items-center gap-4 lg:gap-8">
          <div className="hidden text-right sm:block">
            <div className="font-mono text-[10px] uppercase tracking-[0.25em] text-muted">clock</div>
            <div className="font-mono text-lg tabular-nums text-text">{wall}</div>
          </div>
          <div className="text-right">
            <div className="font-mono text-[10px] uppercase tracking-[0.25em] text-muted">elapsed</div>
            <div className="font-mono text-2xl font-medium tabular-nums text-primary lg:text-3xl">{fmtElapsed(now - startedAt)}</div>
          </div>
          <button
            onClick={resetTimer}
            aria-label="Reset timer"
            className="rounded-lg border border-border px-3 py-2 font-mono text-xs uppercase tracking-wider text-muted transition hover:border-primary hover:text-primary"
          >
            reset
          </button>
          {live && <AudienceCountPill onOpen={() => setShare(true)} />}
          <LiveStatusBadge state={liveCtx?.connection} role={liveCtx?.role} online={liveCtx?.online} />
          {live && (
            <button
              onClick={() => setShare((v) => !v)}
              title="Share links (Q), viewer + presenter QR"
              aria-label="Share session links"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-border text-muted transition hover:border-accent hover:text-accent"
            >
              <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <path d="M14 14h3M20 14v3M14 20h3M20 20h.01M17 17v.01" />
              </svg>
            </button>
          )}
        </div>
      </header>
      <AudienceRefusingNotice state={liveCtx?.connection} />

      {shareOverlay}

      {/* main: flex row; each column is a min-h-0 flex-col so inner regions can
          shrink. Thumbnails get capped/flexible heights; the notes panel always
          keeps a guaranteed, scrollable minimum. */}
      <main
        aria-label="Presenter view"
        data-pi-focus-home
        tabIndex={-1}
        className="flex min-h-0 flex-1 flex-col gap-5 p-5 outline-none lg:flex-row lg:gap-7 lg:p-7"
      >
        {/* current, hidden in focus mode (it's on the room's screen anyway) */}
        {!focused && (
          <section className="flex min-h-0 min-w-0 flex-col gap-3 lg:flex-[1.55]">
            <Label dot>
              {ended
                ? "On screen · end card"
                : `On screen · ${String(index + 1).padStart(2, "0")} / ${String(norm.length).padStart(2, "0")}${skipped[index] ? " · skipped when presenting" : ""}`}
            </Label>
            <div className="h-[30vh] min-h-0 min-w-0 lg:h-auto lg:flex-1">
              <Thumb Component={Current} reveal={{ step: rawStep, slideIndex: index }} testId="presenter-preview-current" />
            </div>
            {total > 0 && <StepIndicator step={step} total={total} ended={ended} atEnd={atEnd} />}
            {navRow}
          </section>
        )}

        {/* next + notes (full width in focus mode) */}
        <aside className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {/* next preview hidden on phones to give notes the room, and in focus mode.
              The height share (basis) sits on THIS wrapper, a flex child of the aside,
              which has a definite height, so the inner preview can be flex-1 and fill
              it. (A % basis on an auto-height parent doesn't resolve, which collapsed
              the box to its min-height and made the preview render tiny.) */}
          {!focused && (
            <div className="hidden min-h-[120px] shrink basis-[34%] flex-col gap-3 lg:flex">
              <Label>{ended ? "Deck ended" : Next ? `Next up${skipNote}` : "End of deck"}</Label>
              <div className="min-h-0 min-w-0 flex-1 opacity-80">
                {Next ? <div aria-hidden className="h-full w-full"><Thumb Component={Next} slide={nextIndex ?? index + 1} interactive={false} testId="presenter-preview-next" /></div> : <div className="h-full w-full rounded-2xl border border-dashed border-border" />}
              </div>
            </div>
          )}

          {/* notes (default tab) + one tab per plugin console, with the
              maximize toggle. */}
          <PresenterPanel variant="desktop" notes={notes ?? noNotes} focused={focused} onToggleFocus={toggleFocus} />
          {/* pin nav under the panel when the current column (which normally holds it)
              is hidden by focus mode */}
          {focused && navRow}
        </aside>
      </main>
    </div>
  );
}
