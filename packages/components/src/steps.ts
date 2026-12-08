import { createContext, useContext, useId, useLayoutEffect } from "react";

// A slide's reveal slots: what the engine's `<Step>` and the free layer's `reveal` count
// against. The engine provides it around the active slide (its StepsProvider); the
// components read it, so a layout's free layer reveals items in the same steps as the
// slide's own `<Step>`s. Outside a provider (a thumbnail, a still, a component rendered on
// its own) nothing is hidden.

export interface StepsApi {
  /** How many reveal slots of the slide are shown. */
  step: number;
  /** Claim `weight` consecutive reveal slots (default 1). Idempotent per id. */
  register(id: string, weight?: number): void;
  unregister(id: string): void;
  /** 1-based index of the first slot this id occupies, or 0 until registered. */
  startOf(id: string): number;
}

export const StepsContext = createContext<StepsApi | null>(null);

/** Claims `count` reveal slots of the slide and returns how many of them are shown: 0 to
 *  `count`. Outside a provider every one is shown. */
export function useRevealSlots(count: number): number {
  const ctx = useContext(StepsContext);
  const id = useId();
  const weight = Math.max(0, Math.floor(count));
  useLayoutEffect(() => {
    if (!weight) return;
    ctx?.register(id, weight);
    return () => ctx?.unregister(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weight]);
  if (!ctx) return weight;
  const start = ctx.startOf(id);
  if (start === 0) return 0; // not registered on this render yet
  return Math.max(0, Math.min(weight, ctx.step - start + 1));
}
