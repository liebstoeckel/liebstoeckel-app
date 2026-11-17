// A hand edit on a slide is a list of splices on one file, each carrying the text
// it replaces. Whoever holds the file (the dev server locally, the live document
// hosted) checks every `expect` before touching anything, so an edit worked out
// against an older version of the file is refused instead of landing in the wrong
// place. The inverse of an applied edit is an edit too: undo is "apply the
// inverse", checked the same way. Pure and browser-safe.

export interface Splice {
  from: number;
  to: number;
  /** The text at [from, to) the splice was worked out against. */
  expect: string;
  insert: string;
}

export type ApplyResult = { ok: true; text: string; inverse: Splice[] } | { ok: false; reason: "stale" | "invalid" };

/** Upper bounds for one edit: a hand edit touches a few characters. */
export const MAX_SPLICES = 16;
export const MAX_INSERT = 20_000;

export function isSplice(s: unknown): s is Splice {
  if (!s || typeof s !== "object") return false;
  const { from, to, expect, insert } = s as Record<string, unknown>;
  return (
    Number.isInteger(from) &&
    Number.isInteger(to) &&
    (from as number) >= 0 &&
    (to as number) >= (from as number) &&
    typeof expect === "string" &&
    typeof insert === "string" &&
    insert.length <= MAX_INSERT &&
    expect.length === (to as number) - (from as number)
  );
}

/** Splices sorted by position, or null when they are malformed or overlap. */
export function orderedSplices(splices: readonly Splice[]): Splice[] | null {
  if (splices.length === 0 || splices.length > MAX_SPLICES || !splices.every(isSplice)) return null;
  const sorted = [...splices].sort((a, b) => a.from - b.from);
  for (let i = 1; i < sorted.length; i++) if (sorted[i]!.from < sorted[i - 1]!.to) return null;
  return sorted;
}

/** Whether every splice still finds the text it expects in `text`. */
export function splicesFit(text: string, sorted: readonly Splice[]): boolean {
  return sorted.every((s) => s.to <= text.length && text.slice(s.from, s.to) === s.expect);
}

/** The inverse of sorted splices, in the coordinates of the text after them. */
export function inverseOf(sorted: readonly Splice[]): Splice[] {
  let delta = 0;
  return sorted.map((s) => {
    const from = s.from + delta;
    delta += s.insert.length - s.expect.length;
    return { from, to: from + s.insert.length, expect: s.insert, insert: s.expect };
  });
}

/** Apply splices (non-overlapping, any order) to `text`, all or nothing. */
export function applySplices(text: string, splices: readonly Splice[]): ApplyResult {
  const sorted = orderedSplices(splices);
  if (!sorted) return { ok: false, reason: "invalid" };
  if (!splicesFit(text, sorted)) return { ok: false, reason: "stale" };
  let out = "";
  let cursor = 0;
  for (const s of sorted) {
    out += text.slice(cursor, s.from) + s.insert;
    cursor = s.to;
  }
  out += text.slice(cursor);
  return { ok: true, text: out, inverse: inverseOf(sorted) };
}

/** The shortest splice turning `before` (found at `offset`) into `after`: the
 *  common start and end stay. Null when nothing changes. */
export function minimalSplice(offset: number, before: string, after: string): Splice | null {
  if (before === after) return null;
  let pre = 0;
  while (pre < before.length && pre < after.length && before[pre] === after[pre]) pre++;
  let suf = 0;
  while (suf < before.length - pre && suf < after.length - pre && before[before.length - 1 - suf] === after[after.length - 1 - suf]) suf++;
  return { from: offset + pre, to: offset + before.length - suf, expect: before.slice(pre, before.length - suf), insert: after.slice(pre, after.length - suf) };
}

/** Where a range of a file is after splices on it (each given as on the text before
 *  them): moved by what changed before it, grown or shrunk by what changed inside. */
export function rangeAfter(range: { from: number; to: number }, splices: ReadonlyArray<{ from: number; to: number; insert: string }>): { from: number; to: number } {
  let { from, to } = range;
  for (const s of [...splices].sort((a, b) => b.from - a.from)) {
    const d = s.insert.length - (s.to - s.from);
    if (s.to <= range.from) {
      from += d;
      to += d;
    } else if (s.from >= range.from && s.to <= range.to) to += d;
  }
  return { from, to };
}
