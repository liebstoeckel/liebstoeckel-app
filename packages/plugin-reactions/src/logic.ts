import { schema, t, type Delivery, type Infer, type Refusal } from "@liebstoeckel/plugin-sdk";
import { defineMessages, type Locale } from "@liebstoeckel/plugin-sdk/messages";

// Ephemeral floating-emoji reactions. Each entry is one reaction "burst", keyed by
// a generated id. Entries are transient, clients prune expired/over-cap ids via
// recordDelete so the doc never accumulates history.
export const reactionsSchema = schema({
  reactions: t.record(t.object({ emoji: t.string, pid: t.string, ts: t.number })),
});
export type ReactionsState = Infer<typeof reactionsSchema>;

/** A small, tasteful palette. */
export const EMOJI: readonly string[] = ["👏", "❤️", "🎉", "🔥", "😮", "💡"];

/** What each emoji button says to a screen reader. */
export const EMOJI_NAMES: Readonly<Record<string, string>> = {
  "👏": "Applause",
  "❤️": "Love",
  "🎉": "Celebrate",
  "🔥": "Fire",
  "😮": "Wow",
  "💡": "Idea",
};

const EMOJI_NAMES_DE: Readonly<Record<string, string>> = {
  "👏": "Applaus",
  "❤️": "Herz",
  "🎉": "Feiern",
  "🔥": "Feuer",
  "😮": "Wow",
  "💡": "Idee",
};

/** What the reactions say to the room, in English and German. */
export const reactionsMessages = defineMessages({
  en: {
    react: "React",
    label: (name: string) => `React: ${name}`,
    name: (emoji: string) => EMOJI_NAMES[emoji] ?? emoji,
    sending: "Sending your reaction…",
    received: "Reaction received.",
    offline: "Not sent yet. Your reaction is waiting for the connection.",
    refused: (reason: Refusal["reason"]) =>
      reason === "busy"
        ? "Your reaction didn't reach the presenter. The live server is busy, try again in a moment."
        : reason === "full"
          ? "Your reaction didn't reach the presenter: the session is full."
          : "Your reaction didn't reach the presenter.",
  },
  de: {
    react: "Reagieren",
    label: (name: string) => `Reagieren: ${name}`,
    name: (emoji: string) => EMOJI_NAMES_DE[emoji] ?? emoji,
    sending: "Reaktion wird gesendet…",
    received: "Reaktion angekommen.",
    offline: "Noch nicht gesendet. Die Reaktion wartet auf die Verbindung.",
    refused: (reason: Refusal["reason"]) =>
      reason === "busy"
        ? "Die Reaktion ist nicht angekommen. Der Live-Server ist ausgelastet, gleich noch einmal versuchen."
        : reason === "full"
          ? "Die Reaktion ist nicht angekommen: die Sitzung ist voll."
          : "Die Reaktion ist nicht angekommen.",
  },
});

/** The accessible name of an emoji button: its name, or the emoji itself. */
export const emojiLabel = (emoji: string, locale?: Locale): string => {
  const m = reactionsMessages(locale);
  return m.label(m.name(emoji));
};

/** Soft cap on live entries before clients prune the oldest. */
export const MAX_ENTRIES = 60;

/** How long a reaction stays "live" (visible + animating) before it's pruned.
 *  Sits just above the floater animation duration so a burst plays out fully
 *  before it's removed. */
export const WINDOW_MS = 6000;

export interface Reaction {
  id: string;
  emoji: string;
  pid: string;
  ts: number;
}

const all = (state: ReactionsState): Reaction[] =>
  Object.entries(state.reactions).map(([id, r]) => ({ id, emoji: r.emoji, pid: r.pid, ts: r.ts }));

/** Entries still inside the visible window, oldest → newest. */
export function recent(state: ReactionsState, now: number, windowMs = WINDOW_MS): Reaction[] {
  return all(state)
    .filter((r) => r.ts >= now - windowMs)
    .sort((a, b) => a.ts - b.ts);
}

/** Ids that have aged out of the window (to prune). */
export function expired(state: ReactionsState, now: number, windowMs = WINDOW_MS): string[] {
  return all(state)
    .filter((r) => r.ts < now - windowMs)
    .map((r) => r.id);
}

/** Rate-limit predicate: may this participant emit again now? */
export const allowEmit = (lastEmitAt: number, now: number, minIntervalMs = 250): boolean =>
  now - lastEmitAt >= minIntervalMs;

/** Oldest ids beyond the cap, so the live set stays bounded. */
export function overCapIds(state: ReactionsState, max = MAX_ENTRIES): string[] {
  const sorted = all(state).sort((a, b) => a.ts - b.ts);
  if (sorted.length <= max) return [];
  return sorted.slice(0, sorted.length - max).map((r) => r.id);
}

/** How long "Reaction received" stays up once the server has the reaction (ms). */
export const RECEIVED_SHOWN_MS = 2500;

/** Where this viewer's last reaction stands, for the line under the palette, or null for
 *  none: before any reaction, once the reaction was refused (the refusal says so), and a
 *  little while after it was received. `delivery` is the server's word when it
 *  acknowledges writes; without it, connected reads as received. */
export function reactionStatus(opts: {
  sentAt: number | undefined;
  refusalAt: number | undefined;
  delivery?: Delivery;
  connected: boolean;
  /** when the line turned to received, if it has */
  receivedAt?: number;
  now: number;
  locale?: Locale;
}): { state: Delivery; text: string } | null {
  if (opts.sentAt === undefined) return null;
  if (opts.refusalAt !== undefined && opts.refusalAt >= opts.sentAt) return null;
  const state = opts.delivery ?? (opts.connected ? "received" : "sending");
  if (state === "received" && opts.receivedAt !== undefined && opts.now - opts.receivedAt >= RECEIVED_SHOWN_MS) return null;
  return { state, text: reactionsMessages(opts.locale)[state] };
}
