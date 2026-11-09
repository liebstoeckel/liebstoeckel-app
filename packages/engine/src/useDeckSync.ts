import { useCallback, useEffect, useRef, useState } from "react";
import {
  stepForward,
  stepBack,
  stepOnEnter,
  resolveStep,
  totalIsFresh,
  STEP_ALL,
  type StepPos,
} from "./delivery";
import { firstShown, shownNeighbor } from "./slides";

// Cross-window sync over BroadcastChannel. The audience window and the presenter
// window share { index, step, total, totalFor, startedAt }; either can drive. On
// open, a new window broadcasts a "request" and the others reply so it snaps to
// the live state. `step` may be the STEP_ALL sentinel: it is resolved by whoever
// reads it, never written back. A third message, "goto", lets tooling outside the
// deck (the dev-mode sidebar) ask for a slide; it is clamped like any jump.
export type DeckState = {
  index: number;
  step: StepPos;
  total: number;
  /** The slide index `total` describes; see totalIsFresh. */
  totalFor: number;
  /** The terminal end-of-deck screen. Shared rather than window-local so the
   *  presenter can put the audience into it, which is the whole point of the end
   *  screen: the driver decides the deck is over. Any slide change clears it. */
  ended: boolean;
  startedAt: number;
};
type Msg = ({ type: "state" } & DeckState) | { type: "request" } | { type: "goto"; index: number };

const CHANNEL = "liebstoeckel";

/** The state this page last held. The #presenter hash switches a page between the
 *  deck and the presenter view without loading it again; the view that mounts
 *  next starts here, so the slide, its step and the timer stay where they were. */
let lastState: DeckState | null = null;

/** `skipped` marks the slides presenting steps over (by index): next and previous
 *  pass them, and a deck opens on its first shown slide. A jump still lands on one. */
export function useDeckSync(count: number, skipped: readonly boolean[] = []) {
  const skipRef = useRef(skipped);
  skipRef.current = skipped;
  const [state, setState] = useState<DeckState>(() =>
    lastState && lastState.index < count
      ? { ...lastState }
      : {
          index: firstShown(skipped),
          step: 0,
          total: 0,
          totalFor: 0,
          ended: false,
          startedAt: Date.now(),
        },
  );
  const ref = useRef(state);
  ref.current = state;
  useEffect(() => {
    lastState = state;
  }, [state]);
  const chan = useRef<BroadcastChannel | null>(null);
  const clamp = (n: number) => Math.min(Math.max(n, 0), Math.max(count - 1, 0));
  // The channel handler is installed once; "goto" reaches the current setIndex through a ref.
  const setIndexRef = useRef<(n: number) => void>(() => {});

  useEffect(() => {
    const ch = new BroadcastChannel(CHANNEL);
    chan.current = ch;
    ch.onmessage = (e: MessageEvent<Msg>) => {
      const m = e.data;
      if (m.type === "state") {
        setState((s) =>
          s.index === m.index &&
          s.step === m.step &&
          s.total === m.total &&
          s.totalFor === m.totalFor &&
          s.ended === m.ended &&
          s.startedAt === m.startedAt
            ? s
            : {
                index: m.index,
                step: m.step,
                total: m.total,
                totalFor: m.totalFor,
                ended: m.ended,
                startedAt: m.startedAt,
              },
        );
      } else if (m.type === "request") {
        ch.postMessage({ type: "state", ...ref.current });
      } else if (m.type === "goto" && typeof m.index === "number" && Number.isInteger(m.index)) {
        setIndexRef.current(m.index);
      }
    };
    ch.postMessage({ type: "request" });
    return () => ch.close();
  }, []);

  const commit = useCallback((patch: Partial<DeckState>) => {
    setState((s) => {
      const ns = { ...s, ...patch };
      chan.current?.postMessage({ type: "state", ...ns });
      return ns;
    });
  }, []);

  // A jump lands unrevealed: without the explicit step the origin slide's step
  // carried over and partially revealed the target.
  const setIndex = useCallback(
    (updater: number | ((n: number) => number)) =>
      commit({
        index: clamp(typeof updater === "function" ? updater(ref.current.index) : updater),
        step: stepOnEnter("jump"),
        ended: false,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commit, count],
  );
  setIndexRef.current = setIndex;
  const setStep = useCallback((step: StepPos) => commit({ step }), [commit]);
  const setTotal = useCallback(
    (total: number, forIndex: number) => {
      if (ref.current.total !== total || ref.current.totalFor !== forIndex)
        commit({ total, totalFor: forIndex });
    },
    [commit],
  );
  const setEnded = useCallback((ended: boolean) => commit({ ended }), [commit]);
  const resetTimer = useCallback(() => commit({ startedAt: Date.now() }), [commit]);

  // next/prev read the freshest state (ref) so rapid presses don't read stale step.
  //
  // Only PREV is guarded against a stale total. STEP_ALL resolves to exactly `total`,
  // so stepForward always reports advanceSlide whatever the number is: going forward
  // from a fully revealed slide is "next slide" regardless of how many reveals it
  // had. stepBack needs the real count (total - 1), and with a stale 0 it would
  // retreat an extra slide instead. Guarding next() as well would let forward
  // navigation dead-end permanently wherever nothing reports a total.
  const stale = (s: DeckState) => s.step === STEP_ALL && !totalIsFresh(s.totalFor, s.index);
  const next = useCallback(() => {
    const s = ref.current;
    const r = stepForward(resolveStep(s.step, s.total), s.total);
    if (!r.advanceSlide) {
      commit({ step: r.step });
      return;
    }
    // Past the last shown slide there is nowhere to go (the deck shows its end card).
    const to = shownNeighbor(skipRef.current, s.index, 1) ?? (skipRef.current.length ? null : s.index + 1);
    if (to !== null) commit({ index: clamp(to), step: stepOnEnter("forward"), ended: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commit, count]);
  const prev = useCallback(() => {
    const s = ref.current;
    if (stale(s)) return;
    const r = stepBack(resolveStep(s.step, s.total));
    if (!r.retreatSlide) {
      commit({ step: r.step });
      return;
    }
    const to = shownNeighbor(skipRef.current, s.index, -1) ?? (skipRef.current.length ? null : s.index - 1);
    if (to !== null) commit({ index: clamp(to), step: stepOnEnter("backward"), ended: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commit, count]);

  return {
    index: state.index,
    step: state.step,
    total: state.total,
    totalFor: state.totalFor,
    ended: state.ended,
    startedAt: state.startedAt,
    canDrive: true,
    setIndex,
    setStep,
    setTotal,
    setEnded,
    resetTimer,
    next,
    prev,
  };
}
