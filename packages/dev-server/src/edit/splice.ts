// A hand edit on a slide is a list of splices on one file, each carrying the text
// it replaces. Whoever holds the file (the dev server locally, the live document
// hosted) checks every `expect` before touching anything, so an edit worked out
// against an older version of the file is refused instead of landing in the wrong
// place. The inverse of an applied edit is an edit too: undo is "apply the
// inverse", checked the same way. An inverse also carries the text around it: the
// undo of a deletion expects nothing at its place, which any file has anywhere, so
// without its neighbours it would land at a stale offset after a change it did not
// see (an agent's batch, an IDE save) and report success. Pure and browser-safe.

export interface Splice {
  from: number;
  to: number;
  /** The text at [from, to) the splice was worked out against. */
  expect: string;
  insert: string;
  /** The text right before `from` the splice expects (checked, never written). */
  before?: string;
  /** The text right after `to` the splice expects (checked, never written). */
  after?: string;
}

export type ApplyResult = { ok: true; text: string; inverse: Splice[] } | { ok: false; reason: "stale" | "invalid" };

/** Upper bounds for one edit: a hand edit touches a few characters. */
export const MAX_SPLICES = 16;
export const MAX_INSERT = 20_000;
/** The neighbouring characters an inverse carries on each side. */
export const CONTEXT = 32;

export function isSplice(s: unknown): s is Splice {
  if (!s || typeof s !== "object") return false;
  const { from, to, expect, insert, before, after } = s as Record<string, unknown>;
  const context = (c: unknown) => c === undefined || (typeof c === "string" && c.length <= CONTEXT);
  return (
    context(before) &&
    context(after) &&
    (before === undefined || (before as string).length <= (from as number)) &&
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

/** Whether every splice still finds the text it expects in `text`, and the text it
 *  expects around it. */
export function splicesFit(text: string, sorted: readonly Splice[]): boolean {
  return sorted.every(
    (s) =>
      s.to <= text.length &&
      text.slice(s.from, s.to) === s.expect &&
      (s.before === undefined || (s.before.length <= s.from && text.slice(s.from - s.before.length, s.from) === s.before)) &&
      (s.after === undefined || text.slice(s.to, s.to + s.after.length) === s.after),
  );
}

/** The inverse of sorted splices, in the coordinates of the text after them. Given
 *  that text, each one carries up to `CONTEXT` characters on either side of it. */
export function inverseOf(sorted: readonly Splice[], textAfter?: string): Splice[] {
  let delta = 0;
  return sorted.map((s) => {
    const from = s.from + delta;
    delta += s.insert.length - s.expect.length;
    const to = from + s.insert.length;
    const inv: Splice = { from, to, expect: s.insert, insert: s.expect };
    if (textAfter === undefined) return inv;
    return { ...inv, before: textAfter.slice(Math.max(0, from - CONTEXT), from), after: textAfter.slice(to, to + CONTEXT) };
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
  return { ok: true, text: out, inverse: inverseOf(sorted, out) };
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

/** The changes from `before` to `after` as splices over the characters that change
 *  only: whatever both texts share in order (runs of two characters or more) stays
 *  in place. In a live document another editor's concurrent typing is anchored to
 *  the characters around it; a splice that deletes and rewrites characters it does
 *  not change (a bullet's string that becomes the second line of the one above,
 *  quotes and all) would leave that typing outside the rewritten text, in the middle
 *  of the code. Kept characters keep it where it was typed. Falls back to one splice
 *  for long stretches or more places than a change may carry. */
export function charSplices(before: string, after: string): Splice[] {
  const one = minimalSplice(0, before, after);
  if (!one) return [];
  const a = one.expect;
  const b = one.insert;
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0 || n * m > 250_000) return [one];
  // Longest common subsequence of characters (at most 500 long, so 16 bits hold it).
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const runs: Array<{ i: number; j: number; len: number }> = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) {
      const last = runs[runs.length - 1];
      if (last && last.i + last.len === i && last.j + last.len === j) last.len++;
      else runs.push({ i, j, len: 1 });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) i++;
    else j++;
  }
  // A lone shared character (a space, a letter) is no anchor worth a splice of its own;
  // a run never starts or ends inside a character written as two code units.
  const low = (c: number) => c >= 0xdc00 && c <= 0xdfff;
  const high = (c: number) => c >= 0xd800 && c <= 0xdbff;
  const kept: typeof runs = [];
  for (const r of runs) {
    let { i, j, len } = r;
    if (len > 0 && low(a.charCodeAt(i))) (i++, j++, len--);
    if (len > 0 && high(a.charCodeAt(i + len - 1))) len--;
    if (len >= 2) kept.push({ i, j, len });
  }
  const out: Splice[] = [];
  let i = 0;
  let j = 0;
  for (const r of [...kept, { i: n, j: m, len: 0 }]) {
    if (r.i > i || r.j > j) out.push({ from: one.from + i, to: one.from + r.i, expect: a.slice(i, r.i), insert: b.slice(j, r.j) });
    i = r.i + r.len;
    j = r.j + r.len;
  }
  return out.length > MAX_SPLICES ? [one] : out;
}

/** The changes from `before` to `after` as splices that each cover only what changed:
 *  the lines that differ, found by a line diff, each trimmed to the characters that
 *  differ. A change to several places of a file (a list item taken out and the
 *  `parts` keys after it renumbered) is then several small splices rather than one
 *  that rewrites everything between them, so an earlier undo step anchored in the
 *  text between them keeps its place. Falls back to one splice for very long texts. */
export function diffSplices(before: string, after: string): Splice[] {
  if (before === after) return [];
  let pre = 0;
  while (pre < before.length && pre < after.length && before[pre] === after[pre]) pre++;
  let suf = 0;
  while (suf < before.length - pre && suf < after.length - pre && before[before.length - 1 - suf] === after[after.length - 1 - suf]) suf++;
  // Whole lines around what changed, so the diff compares lines as the file has them.
  const lineStart = before.lastIndexOf("\n", pre - 1) + 1;
  const start = Math.min(lineStart, pre);
  const a = before.slice(start, before.length - suf);
  const b = after.slice(start, after.length - suf);
  const al = a.split(/(?<=\n)/);
  const bl = b.split(/(?<=\n)/);
  const one = minimalSplice(start, a, b);
  if (al.length * bl.length > 250_000 || al.length < 2 || bl.length < 2) return one ? [one] : [];
  // Longest common subsequence of lines.
  const n = al.length;
  const m = bl.length;
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = al[i] === bl[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: Splice[] = [];
  let i = 0;
  let j = 0;
  let at = start;
  let hunk: { from: number; a: string; b: string } | null = null;
  const flush = () => {
    if (!hunk) return;
    const sp = minimalSplice(hunk.from, hunk.a, hunk.b);
    if (sp) out.push(sp);
    hunk = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && al[i] === bl[j]) {
      flush();
      at += al[i]!.length;
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      hunk ??= { from: at, a: "", b: "" };
      hunk.b += bl[j++]!;
    } else {
      hunk ??= { from: at, a: "", b: "" };
      hunk.a += al[i]!;
      at += al[i++]!.length;
    }
  }
  flush();
  // More places than a change may carry: one splice over all of them.
  return out.length > MAX_SPLICES ? (one ? [one] : []) : out;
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
