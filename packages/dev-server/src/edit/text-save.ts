// What an editor does with a save from the text being typed in, before it plans it on
// the file: the same rules for every editor that hosts the page (the dashboard, the
// dev server's own UI, the browser tests' stand-in), so none of them drifts. Pure and
// browser-safe.
//
// - A save that answers the editor's own request for the text and its selection (a
//   mark, a paste while typing) carries that request; any other is the typing alone.
// - A mark on a selection that the slide's rebuild widened to all of the text is not
//   put on all of it: the typing is saved and the person is asked to select again. A
//   mark with nothing selected is said, never silently dropped.
// - While another editor's change to the text waits for the person's choice, no save
//   of that text is planned, except the one the person asked for with "Use my text",
//   and only over the text the notice showed.

import { markCommit, pasteCommit } from "./editor";
import type { BarAction, FrameEditMessage, SkipReason } from "./messages";
import { typedText, type EditCommit, type PlanContext, type RefusalCode } from "./plan";
import { layoutElement, layoutStrings } from "./rich";
import { plainText } from "@liebstoeckel/components/markup";

/** A mark or a paste the editor asked the page to send the text for (`keep`), and where
 *  the editor knew the selection was when it asked (characters as shown). */
export type PendingText = ({ action: BarAction } | { paste: string[] }) & { keep: number; range?: { from: number; to: number } };

/** Another editor changed the text being typed in while the person had unsaved typing:
 *  the text the slide shows (`theirs`) and the person's (`typed`). `mine`: the person
 *  chose to write theirs over it, which the next save of this text does. */
export interface TextConflict {
  session: number;
  theirs: string;
  typed: string;
  mine?: boolean;
}

export const SAVE_WORDS = {
  conflict: "Someone else changed this text while you typed. Nothing is saved over their words until you choose: use your text, undo your typing, or copy it.",
  moved: "The selection moved while the slide was saved. Select the words again.",
  noWords: "Select some words first.",
  gone: "The text being typed in is gone from the slide. Click it again.",
  noMarks: "This text takes no marks by hand.",
  unsaved: "The text could not be saved, so the mark was not put on it. Try again in a moment.",
} as const;

/** Words for the page's reason not to send the text for a mark. */
export const SKIP_WORDS: Record<SkipReason, string> = {
  changed: SAVE_WORDS.conflict,
  lost: SAVE_WORDS.gone,
  selection: SAVE_WORDS.moved,
  refused: SAVE_WORDS.unsaved,
};

export type SaveDecision =
  /** Answer the page with a refusal; `words` for the person (null: nothing new to say). */
  | { kind: "refuse"; code: RefusalCode; words: string | null }
  /** Nothing to save: answer ok with no change. */
  | { kind: "nothing"; say?: string }
  /** Plan this commit. `mark`: it carries the editor's mark; `again`: ask for the text
   *  once more after it (a mark that waits for its typing); `say`: words for the person. */
  | { kind: "plan"; commit: EditCommit; mark: boolean; again: BarAction | null; say?: string };

export interface TextSaveInput {
  save: Extract<FrameEditMessage, { type: "edit-text"; phase: "save" }>;
  /** The text the editor allowed (null: none): whether it takes marks and list keys. */
  allowed: { id: number; marks: boolean; list: boolean } | null;
  pending: PendingText | null;
  conflict: TextConflict | null;
}

export interface TextSaveOutput {
  decision: SaveDecision;
  /** The request the editor still waits for (the one this save answered is gone). */
  pending: PendingText | null;
  conflict: TextConflict | null;
}

/** The typing alone of a commit: a layout's text as it is (all of it is one change), an
 *  MDX text's changed texts only. */
function typingOf(commit: EditCommit): EditCommit | null {
  const first = commit.changes[0];
  if (!first) return null;
  const list = first.target.kind === "rich" ? commit.changes : commit.changes.filter((c) => typedText(c.target.original, c.now) !== c.target.original);
  return list.length ? { changes: list.slice() } : null;
}

const sp = (s: string) => s.replace(/ /g, " ");

/** Decide what to do with a save from the page. */
export function decideTextSave(input: TextSaveInput): TextSaveOutput {
  const { save, allowed } = input;
  let pending = input.pending;
  let conflict = input.conflict;
  const out = (decision: SaveDecision): TextSaveOutput => ({ decision, pending, conflict });
  if (!allowed || allowed.id !== save.session) return out({ kind: "refuse", code: "invalid", words: null });
  // Another editor's change waits for the person: only the save they asked for goes
  // (the page writes it over the text the notice showed, and only while the slide still
  // shows that text; the file is checked against it as for any save).
  if (conflict && conflict.session === save.session) {
    if (!conflict.mine || save.commit.list || save.sel) return out({ kind: "refuse", code: "stale", words: null });
    conflict = null;
  }
  let commit: EditCommit | null = save.commit;
  let mark = false;
  let again: BarAction | null = null;
  let say: string | undefined;
  const pm = pending;
  if (save.sel && pm && pm.keep === save.sel.for) {
    pending = null;
    if (!allowed.marks) return out({ kind: "refuse", code: "invalid", words: SAVE_WORDS.noMarks });
    const first = save.commit.changes[0];
    const len = first ? typedText(first.target.original, first.now).length : 0;
    const a = Math.min(save.sel.a, len);
    const b = Math.min(Math.max(save.sel.b, a), len);
    // The editor knew a narrower selection when it asked; the page now sends all of the
    // text (the slide's rebuild moved it): never all of it, the typing alone is saved.
    const asked = pm.range;
    const widened = !!asked && asked.to > asked.from && a === 0 && b === len && asked.to - asked.from < len;
    if (widened) {
      commit = typingOf(save.commit);
      say = SAVE_WORDS.moved;
    } else if ("paste" in pm) {
      // A paste while typing: the typing and the pasted lines at its selection, as one change.
      commit = pasteCommit({ commit: save.commit, sel: save.sel }, pm.paste);
      if (!commit) return out({ kind: "refuse", code: "invalid", words: null });
    } else {
      const decided = markCommit({ commit: save.commit, sel: save.sel }, pm.action);
      commit = decided.commit;
      mark = decided.mark;
      if (decided.again) again = pm.action;
      // A mark that goes on words, with none selected: said, not silently dropped.
      if (!mark && !decided.again && "wrap" in pm.action && b <= a) say = SAVE_WORDS.noWords;
    }
  }
  if (!commit) return out({ kind: "nothing", ...(say ? { say } : {}) });
  // A list key only in a text the editor said takes them.
  if (commit.list && !allowed.list) return out({ kind: "refuse", code: "invalid", words: null });
  return out({ kind: "plan", commit, mark, again, ...(say ? { say } : {}) });
}

/** The page could not send the text for the editor's request: the request is dropped
 *  (when it is the one waited for) and the person told why. */
export function skipText(m: Extract<FrameEditMessage, { type: "edit-text"; phase: "skip" }>, pending: PendingText | null): { pending: PendingText | null; words: string | null } {
  if (!pending || pending.keep !== m.for) return { pending, words: null };
  return { pending: null, words: SKIP_WORDS[m.why] };
}

/** A notice from the page that another editor changed the text being typed in: the
 *  conflict to keep (null for any other notice). */
export function conflictOf(m: Extract<FrameEditMessage, { type: "edit-text"; phase: "miss" }>): TextConflict | null {
  return m.why === "changed" && m.session !== undefined && m.theirs !== undefined ? { session: m.session, theirs: m.theirs, typed: m.text ?? "" } : null;
}

/** The words a layout text has in the file now, as the slide shows them, for a save of it
 *  the editor refused as behind its file (`stale`): the page then knows when the slide
 *  caught up with the change it was refused for. Only a layout text named by its part
 *  (an MDX text's stamp moves with the file; the page waits for a fresh one). */
export function staleText(ctx: PlanContext, commit: EditCommit): string | undefined {
  const t = commit.changes[0]?.target;
  const file = ctx.slide.file;
  if (commit.changes.length !== 1 || t?.kind !== "rich" || typeof t.part !== "string" || !file || !/\.(tsx|jsx|mdx)$/.test(file)) return undefined;
  const source = ctx.read(file);
  const found = source === null ? null : layoutElement(file, source);
  if (source === null || !found) return undefined;
  // (A big-number slide's part names say `stat` where the prop is `stats`.)
  const s = layoutStrings(source, found).find((x) => x.path.replace(/^stats\./, "stat.") === t.part);
  return s ? plainText(s.value) : undefined;
}
