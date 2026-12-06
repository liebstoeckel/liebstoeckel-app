// What a click on a locked part leads to: the reason, as the host's own words, and one
// next step beside it. The dashboard offers "Ask the assistant" (the part goes into the
// next message as a pointer, as Point does), `liebstoeckel dev` offers "Note it for your
// agent" (an annotation pinned to the part with the reason as its first line). The
// reason always comes from the closed lock keys (lock-words.ts), worked out by the host
// from the click's refusal code, never from words the page sent: the page runs deck
// code, and a note's first line goes to the author's agent. Pure and browser-safe.

import { lockOf } from "./locks";
import { LOCK_WORDS, type LockKey } from "./lock-words";
import type { EditBox, HitWhat } from "./messages";
import type { RefusalCode } from "./plan";

const REFUSALS = new Set<string>(["stale", "not-on-slide", "from-code", "ambiguous", "no-marks", "invalid", "too-much"]);

/** Whether a value is a refusal code (an answer read off the wire). */
export const isRefusalCode = (v: unknown): v is RefusalCode => typeof v === "string" && REFUSALS.has(v);

/** The lock key for a click the host refused with `code` (null: nothing to say yet,
 *  the slide is behind its file, or the part is not locked). */
export function lockForRefusal(what: HitWhat, code: RefusalCode): LockKey | null {
  const why = lockOf(what, { kind: what.kind, ok: false, refusal: { code, words: "" } });
  return why === "keep" ? null : why;
}

/** The reason in one sentence, without the advice that follows it ("Ask the assistant
 *  to change it"): what a note for the author's agent starts with. */
export function lockReason(key: LockKey): string {
  const words: string = LOCK_WORDS[key];
  const cut = words.search(/\.\s+Ask\b/);
  return cut > 0 ? words.slice(0, cut + 1) : words;
}

/** Whether a refusal's words send the person to the assistant ("... Ask the
 *  assistant."): the hosts put the next step beside those where a part is known. */
export const invitesAssistant = (words: string): boolean => /\bask the assistant\b/i.test(words);

/** What a locked layout part is, in the words Point names parts with, where its name
 *  says (the heading, a bullet, the chart): a pointer then names the part the person
 *  clicked, not only what lies at its middle. Null: Point's own answer stands. */
export function lockedPointKind(name: string | undefined): "title" | "heading" | "bullet" | "quote" | "chart" | "image" | null {
  if (!name) return null;
  const n = name.replace(/^(left|right)\./, "");
  if (n === "title") return "title";
  if (n === "subtitle" || n === "kicker") return "heading";
  if (/^bullets\.\d{1,2}$/.test(n)) return "bullet";
  if (n === "quote") return "quote";
  if (n === "chart") return "chart";
  if (n === "image") return "image";
  return null;
}

/** The host a locked part is clicked in: the dashboard's workspace (`role`: the
 *  person's role on the deck; `assistantOff`: why the assistant cannot take a message
 *  now, null when it can), or `liebstoeckel dev`. */
export type LockedHost = { kind: "dashboard"; role: "edit" | "view"; assistantOff: string | null } | { kind: "dev" };

/** The button beside a locked part's reason: Ask the assistant (`off`: it says why
 *  instead of acting), or Note it for your agent. */
export type LockedStep = { kind: "ask"; label: "Ask the assistant"; off: string | null } | { kind: "note"; label: "Note it for your agent" };

/** The next step a refusal offers (null: none, as for a slide behind its file, which
 *  the page asks about again once it caught up, or a person who may only view). */
export function lockedStep(host: LockedHost, code: RefusalCode | null = null): LockedStep | null {
  if (code === "stale") return null;
  if (host.kind === "dev") return { kind: "note", label: "Note it for your agent" };
  if (host.role !== "edit") return null;
  return { kind: "ask", label: "Ask the assistant", off: host.assistantOff };
}

/** A box in the page's viewport (fractions of it, as the page reports a click) as
 *  fractions of the slide's 16:9 box, which the deck fits whole into the viewport and
 *  centres. The shell works it out from the frame's own size, so the page names no
 *  place of its own. Null for a frame with no size. */
export function stageBoxOf(box: EditBox, vw: number, vh: number): EditBox | null {
  if (!(vw > 0) || !(vh > 0)) return null;
  const scale = Math.min(vw / 1280, vh / 720);
  const sw = 1280 * scale;
  const sh = 720 * scale;
  const ox = (vw - sw) / 2;
  const oy = (vh - sh) / 2;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const x0 = clamp((box.x * vw - ox) / sw);
  const y0 = clamp((box.y * vh - oy) / sh);
  const x1 = clamp(((box.x + box.w) * vw - ox) / sw);
  const y1 = clamp(((box.y + box.h) * vh - oy) / sh);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  const r = (n: number) => Math.round(n * 10_000) / 10_000;
  return { x: r(x0), y: r(y0), w: r(x1 - x0), h: r(y1 - y0) };
}

/** The annotation that notes a locked part for the author's agent: on the part's slide,
 *  a frame drawn round the part's box (stage space) and a comment at its top left whose
 *  first line is the reason, then what the author adds. */
export function lockNote(slide: number, box: EditBox, why: LockKey, added = ""): { slideIndex: number; comments: Array<{ x: number; y: number; text: string }>; strokes: Array<{ points: Array<[number, number]> }>; space: "stage" } {
  const r = (n: number) => Math.round(n * 10_000) / 10_000;
  const x0 = r(box.x);
  const y0 = r(box.y);
  const x1 = r(box.x + box.w);
  const y1 = r(box.y + box.h);
  const more = added.trim();
  return {
    slideIndex: slide,
    comments: [{ x: x0, y: y0, text: more ? `${lockReason(why)}\n${more}` : lockReason(why) }],
    strokes: [{ points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] }],
    space: "stage",
  };
}

