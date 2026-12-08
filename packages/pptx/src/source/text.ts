// Text from a deck's source into the model: the layouts' inline markup as runs with the
// markup's own marks (the closed set the layouts draw), a line break as `\n` in a run (the
// markup writes it as U+2028; a `\n` there starts the next paragraph).

import { parseRich, plainText } from "@liebstoeckel/components/markup";
import type { Paragraph, Run } from "../model";

/** A markup string as runs. The markup's line break inside a paragraph (U+2028) is the
 *  model's `\n` in a run. */
export function runsOf(markup: string): Run[] {
  return parseRich(markup).map((r) => ({ text: r.text.replace(/\u2028/g, "\n"), marks: { ...r.marks } }));
}

/** A markup string as one paragraph of a level. */
export function paragraphOf(markup: string, level: 0 | 1 = 0): Paragraph {
  return { level, runs: runsOf(markup) };
}

/** A markup string as paragraphs, one per line the string writes (a blank line is kept). */
export function paragraphsOf(markup: string): Paragraph[] {
  return markup.split("\n").map((line) => paragraphOf(line));
}

/** The words of a markup string without its marks. */
export const plain = (markup: unknown): string => (typeof markup === "string" ? plainText(markup) : "");

/** Notes as the presenter reads them: a plain string, or the text of a notes element
 *  (`export const notes = (<div><p>{"..."}</p></div>)`), one line per paragraph. Only the
 *  words are read: string literals and the text between tags, never anything run. */
export function notesText(src: string): string {
  const m = /export\s+const\s+notes\s*(?::[^=]+)?=\s*/.exec(src);
  if (!m) return "";
  const at = m.index + m[0].length;
  const rest = src.slice(at, at + 200_000);
  const str = /^(["'`])((?:\\.|(?!\1)[^\\])*)\1/.exec(rest);
  if (str) return unescape(str[2]!, str[1]!);
  // The element up to the statement's end: `);` at a line's start or the next export.
  const end = rest.search(/\n\s*\);?\s*\n|\nexport\s/);
  const jsx = end < 0 ? rest : rest.slice(0, end);
  const blocks = jsx.split(/<\/(?:p|li|h[1-6]|div)>|<br\s*\/?>/i);
  const lines: string[] = [];
  for (const b of blocks) {
    let text = "";
    const re = /\{\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1\s*\}|>([^<>{}]+)</g;
    for (const t of b.matchAll(re)) text += t[2] !== undefined ? unescape(t[2], t[1]!) : t[3]!.replace(/\s+/g, " ");
    text = text.replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
  }
  return lines.join("\n");
}

function unescape(body: string, quote: string): string {
  if (quote === "`") return body.replace(/\\([`\\$])/g, "$1");
  try {
    return JSON.parse(`"${body.replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"')}"`) as string;
  } catch {
    return body;
  }
}
