// The spans of an MDX slide: the text nodes of its Markdown, each with its place in the file,
// read from the same compile the deck's build runs (its edit stamps), and new words written
// back into one span with Markdown's own escaping.
//
// A span is a text node whose source is its words verbatim (a paragraph's words between two
// marks, a heading's, a list item's, the words inside bold or a link). A text node with an
// escape or an entity in its source, or one the compiler made up, is not a span: its words
// are reported, never patched. A patch changes only the stretch of the span that changed,
// escapes what it writes so it cannot start markup (emphasis, code, a link, JSX, a heading
// or a list item at the start of a line), and is kept only when the patched file compiles to
// the same text nodes with only that span's words new: the marks around it, the other spans
// and the Markdown's structure stay as they were.
//
// The build is loaded only when an MDX slide is traced or patched.

import { innerLead, lineLead, plainProse, proseOf } from "@liebstoeckel/dev-server/edit";
import type { Capture } from "../walk/types";
import { normalize, parseStamp } from "./boxes";
import type { Literal } from "./tsx";

/** Whether the tracing reads a file as MDX. */
export const traceableMdx = (file: string): boolean => /\.mdx$/i.test(file);

/** A stamped text node of an MDX file as the deck's compile reads it. */
interface Span {
  from: number | null;
  to: number | null;
  exact: boolean;
  value: string;
}

/** The text nodes of an MDX file, in document order, from the deck's own compile. */
const compileSpans = async (source: string, file: string): Promise<Span[]> => (await import("@liebstoeckel/build")).mdxTextSpans(source, file);

/** The spans of an MDX slide's source whose words may show on the slide, in source order:
 *  each text node whose source is its words verbatim and holds a word. */
export async function findSpans(source: string, file: string): Promise<Literal[]> {
  const spans = await compileSpans(source, file);
  return spans
    .filter((s): s is Span & { from: number; to: number } => s.exact && s.from !== null && s.to !== null && /\S/.test(s.value) && plainProse(s.value))
    .sort((a, b) => a.from - b.from)
    .map((s, n) => ({ n, kind: "mdx-text", start: s.from, end: s.to, value: s.value }));
}

/** A stamped capture with only the stamps of the slide's own file: text from another file
 *  (an imported MDX part) is not the slide's to patch, and traces to nothing. `null` keeps
 *  none (a TSX slide read from the same stamped build). */
export function ownStamps(cap: Capture, file: string | null): Capture {
  return {
    ...cap,
    inline: cap.inline.map((x) => {
      if (x.kind !== "text" || x.stamp === undefined) return x;
      const st = parseStamp(x.stamp);
      if (st && file !== null && st.file === file) return x;
      const { stamp: _s, ...rest } = x;
      return rest;
    }),
  };
}

/** Offsets of the words compared as words (`normalize`) in the raw text: where each of
 *  their characters starts, and where the last ends. */
function wordsMap(raw: string): { words: string; at: number[]; end: number } {
  let words = "";
  const at: number[] = [];
  let end = 0;
  let i = 0;
  while (i < raw.length && /\s/.test(raw[i]!)) i++;
  while (i < raw.length) {
    if (/\s/.test(raw[i]!)) {
      let j = i;
      while (j < raw.length && /\s/.test(raw[j]!)) j++;
      if (j >= raw.length) break;
      words += " ";
      at.push(i);
      i = j;
      continue;
    }
    words += raw[i];
    at.push(i);
    i++;
    end = i;
  }
  return { words, at, end };
}

/** The splice that turns a span's words into `value` in the source: the stretch of the span
 *  that changed, and its new source text, escaped as MDX prose. Null when nothing changed;
 *  a problem when the span is not in the source as traced. */
export function spanSplice(source: string, l: Literal, value: string): { from: number; to: number; text: string } | { problem: string } | null {
  const raw = source.slice(l.start, l.end);
  if (raw !== l.value || !plainProse(raw)) return { problem: "the span is not in the source as traced" };
  const old = wordsMap(raw);
  const now = normalize(value);
  if (old.words === now) return null;
  let p = 0;
  while (p < old.words.length && p < now.length && old.words[p] === now[p]) p++;
  let s = 0;
  while (s < old.words.length - p && s < now.length - p && old.words[old.words.length - 1 - s] === now[now.length - 1 - s]) s++;
  const a = p;
  const b = old.words.length - s;
  const from = l.start + (a < old.words.length ? old.at[a]! : old.end);
  const to = l.start + (b < old.words.length ? old.at[b]! : old.end);
  const typed = now.slice(p, now.length - s);
  return { from, to, text: typed ? proseOf(typed, innerLead(lineLead(source, from))) : "" };
}

/** The source with one span's words replaced by `value` (only the stretch that changed),
 *  and nothing else changed. Throws when the patched file does not compile to the same text
 *  nodes with only that span's words new. */
export async function patchSpan(source: string, file: string, l: Literal, value: string): Promise<string> {
  const sp = spanSplice(source, l, value);
  if (sp === null) return source;
  if ("problem" in sp) throw new Error(sp.problem);
  const next = `${source.slice(0, sp.from)}${sp.text}${source.slice(sp.to)}`;
  const delta = next.length - source.length;
  const before = await compileSpans(source, file);
  const after = await compileSpans(next, file);
  const same =
    before.length === after.length &&
    before.every((x, i) => {
      const y = after[i]!;
      if (x.from === l.start && x.to === l.end) return y.from === l.start && y.to === l.end + delta && normalize(y.value) === normalize(value);
      if (x.from === null || x.to === null) return y.from === null && y.value === x.value;
      const shift = x.from >= l.end ? delta : 0;
      return y.from === x.from + shift && y.to === x.to + shift && y.exact === x.exact && y.value === x.value;
    });
  if (!same) throw new Error(`the patched span does not read back as ${JSON.stringify(value)}`);
  return next;
}
