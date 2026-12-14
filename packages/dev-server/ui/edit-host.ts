import type { LayerView } from "../src/edit/model/layer";
import { BREAK_WORDS, HELD_WORDS, MOVE_KEYS, SELECT_PART, manyPick, newItem, placeWords, type PlaceKind, canvasBoxOf, selectable, marqueeItems, withoutContainers, reduceSelection, type ManyChange, type CanvasBox, type PlaceMove, CLIP_WORDS, LOOSE_TEXT, PAGE_BURST, PAGE_WINDOW_MS, barState, catchPaste, clipLines, clipMessage, clipTarget, commandView, pasteStrings, readClip, readClipJson, writeClip, type Clip, blockNoun, rangeAfter, boundKeys, command, isMac, pickPath, conflictOf, decideTextSave, skipText, type PendingText, type TextConflict, isLockKey, isRefusalCode, LOCK_WORDS, clickLock, type LastLocks, lockNote, stageBoxOf, type HitWhat, type LockKey, readFrameEdit, routeKey, runCommand, type BarAction, type BarState, type BlockAction, type BlockTarget, type EditActions, type EditAsk, type EditBox, type EditorEditMessage, type EditRequest, type EditState, type FrameEditMessage, type KeyFrom, type KeyLike, type LayoutTarget, type ListOp, type ListState, type OpSelection, type PartChange, type PartFigure, type Pick, type Selection, type Splice } from "../src/edit";
import type { CommandId, RunArg, RunResult } from "../src/edit";
import type { DevTransport } from "../drawer/bridge";

// Edit mode in the dev shell: the deck's page (the drawer runs the shared edit
// code) makes a clicked text editable and sends what is typed; this side asks the dev
// server what a click picked (`hit`) and hands each change to it as one request
// (`ops`), which it plans against the file on disk and writes, and tells the page the
// answer. A mark is this side's: the page sends its text and selection for it. Undo walks this tab's own edits back
// through the server, refused where the text changed since, and goes back to the
// slide of the change with what it changed selected again. Keys, the shell's own
// and those the page reports, go through the editor's key router (as in the
// dashboard), so a key means the same whichever window has the focus.

/** `source` names of the edit messages between the deck's page and the shell. */
export const DEV_EDIT_FRAME = "liebstoeckel-dev-frame";
export const DEV_EDIT_SHELL = "liebstoeckel-dev-shell";

export interface EditView {
  on: boolean;
  /** The page takes Edit mode (the drawer said so). */
  ready: boolean;
  session: { id: number; box: EditBox; bar: BarState; range?: { from: number; to: number } } | null;
  /** What is selected on the slide, as one value (what the page picked and the dev
   *  server accepted, and the text being edited). */
  selection: Selection | null;
  saving: "saving" | "saved" | null;
  /** `conflict`: the text changed on disk while the person typed; nothing is saved over
   *  it (`theirs`) until they choose (`conflict()`). */
  notice: { text: string; typed?: string; conflict?: { theirs: string }; note?: LockedNote } | null;
  /** A note for the author's agent just pinned to a locked part, open for the author to
   *  add what they want (`saving` while that goes to the dev server). */
  noted: { id: string; why: LockKey; slide: number; box: EditBox; text: string; saving?: boolean } | null;
  canUndo: boolean;
  canRedo: boolean;
  /** A part selected on the slide to drag and resize: a block, or a chart (and
   *  whether it moves or only resizes). */
  part: "block" | "moves" | "resizes" | null;
  /** The selected MDX block or list item: what it is in words, and whether it can move
   *  up, move down or go (null: not known yet). */
  block: { noun: string; options: { up: boolean; down: boolean; remove: boolean } | null } | null;
  /** A part of the slide's layout selected (a heading, a bullet), in words, with
   *  what it takes and its hand styles now. */
  layoutPart: {
    name: string;
    noun: string;
    text: boolean;
    /** It frames the layout's chart (a chart slide's card): no text tools. */
    chart?: true;
    box: EditBox;
    current: { tone?: string; size?: string; align?: string; bold: boolean; italic: boolean; hidden: boolean; moved: boolean };
    /** A big-number slide's figure as the file states it (or why it cannot be typed). */
    figure: PartFigure | null;
    /** Its place among the slide's lists (a bullet, a figure, the list around them). */
    list: ListState | null;
    /** What Copy puts on the clipboard for it, as the file stated it at the last read
     *  (null: it cannot be copied, `copyWhy` says why). */
    clip: Clip | null;
    copyWhy: string | null;
    /** An item of the free layer (a text box, a picture, a shape): its kind, order and settings. */
    layer?: LayerView;
    /** Why it cannot be placed freely (null: it can; left out: not known). */
    free?: string | null;
  } | null;
  /** The slide's heading where the page shows it, when it is not the selected part. */
  heading: EditBox | null;
  /** Two or more parts of a layout slide selected together (`layoutPart` is null then),
   *  each as its file stated it at the last read. */
  /** `clip`: all of them as one clip (null with `copyWhy` when they do not copy together;
   *  left out until the server said, while `loading` asks for it). */
  many: { slide: number; names: string[]; parts: Array<Omit<NonNullable<EditView["layoutPart"]>, "box">>; clip?: Clip | null; copyWhy?: string | null; loading?: Promise<void> } | null;
  /** A drag is going on the page: the bar lets the pointer through. */
  dragging: boolean;
  /** The context menu, open where the right click was (fractions of the frame). */
  menu: { x: number; y: number } | null;
  /** The shortcut sheet is open. */
  sheet: boolean;
}

export interface EditHost {
  view(): EditView;
  subscribe(listener: (v: EditView) => void): () => void;
  setOn(on: boolean): void;
  /** Read the selected layout part from its file again (it may have changed on disk):
   *  false when it is let go (the file builds it in code now, with a notice). */
  refreshPart(): Promise<boolean>;
  /** Deck files changed on disk (the agent, an editor): the selected layout part
   *  reads its file again, and is let go only once the file builds it in code. */
  filesChanged(): void;
  undo(): void;
  redo(): void;
  dismiss(): void;
  /** "Note it for your agent" beside a locked part's reason: pin an annotation to the
   *  part, the reason as its first line, and open it (`noted`) for the author's words. */
  noteIt(): Promise<void>;
  /** The author's words under the open note's reason, saved to the same annotation
   *  (`done`: and the note closes). */
  noteMore(text: string, done?: boolean): Promise<void>;
  /** Close the open note as it is. */
  closeNote(): void;
  /** The person's choice for a text that changed on disk while they typed: their text
   *  over it, or the text on disk with their typing put away. */
  conflict(use: "mine" | "theirs"): void;
  /** What is selected now, for the command registry. */
  state(): EditState;
  /** The host's functions the commands call. */
  actions: EditActions;
  /** Close the context menu (focus goes back to the slide) or the shortcut sheet. */
  closeMenu(): void;
  closeSheet(): void;
  /** Run a command of the registry from the shell's menu, on what is selected now. */
  run(id: CommandId, arg?: RunArg): Promise<RunResult>;
  /** A key pressed in the shell (not the deck's frame): true when it was the editor's
   *  (a command ran or was off), so the shell's other key handling leaves it. */
  key(e: KeyLike & { preventDefault?: () => void }, from?: KeyFrom, field?: boolean): boolean;
  destroy(): void;
}

/** A locked part a click was refused on, as the shell keeps it for a note: its slide,
 *  its box as the page reported it (fractions of the frame), and why, as a closed key
 *  worked out here from the refusal (never words the page sent). */
export interface LockedNote {
  slide: number;
  box: EditBox;
  why: LockKey;
}

/** What was selected, as the page can select it again: a part, and maybe a stretch
 *  of its text (in characters as shown). */
export interface Place {
  pick: Pick;
  text?: { from: number; to: number };
  /** Several parts selected together, by name (`pick` is the first of them). */
  items?: string[];
}

export interface EditHostOptions {
  /** Go to a slide (the frame bridge's goto). */
  goto?: (index: number) => void;
}

const COUNT = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];

/** Commands that change the source a page key may start in a short window, as layout
 *  changes from the page are limited: a person presses a few keys a second at most. */
const KEY_BURST = PAGE_BURST;
const KEY_WINDOW_MS = PAGE_WINDOW_MS;

type Answer = { ok?: unknown; code?: unknown; words?: unknown; marks?: unknown; file?: unknown; shifts?: unknown; inverse?: unknown; move?: unknown; resize?: unknown; select?: unknown; size?: unknown; list?: unknown };

const MISS: Record<string, string> = {
  code: "This text comes from the slide's code or data. Ask your agent to change it.",
  mixed: "This text cannot be changed by typing across its formatting. Press Esc to put it back as saved, then change one part at a time, or ask your agent.",
  changed: "This text changed on disk while you typed. Nothing is saved over it until you choose: use your text, or undo your typing. Your text:",
  lost: "The slide changed while you typed, and your text could not stay on it. Here is what you typed:",
  break: BREAK_WORDS,
  unsaved: HELD_WORDS.unsaved,
  key: HELD_WORDS.key,
  again: HELD_WORDS.again,
};

/** A list key's answer from the dev server: applied, with what to select next, or not,
 *  with why in words (`once`: said the first time only). */
function readListAnswer(v: unknown): { done: true; selection: OpSelection | null; words?: string } | { done: false; words: string | null; once: boolean } | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (o.done === true) return { done: true, selection: readOpSelection(o.selection), ...(typeof o.words === "string" ? { words: o.words } : {}) };
  return { done: false, words: typeof o.words === "string" ? o.words : null, once: o.once === true };
}

/** What the page selects for a selection the dev server planned: an MDX block or item
 *  by its place in the file, else a layout's part by its name. */
function pickOf(sel: OpSelection, file: unknown): Pick {
  return sel.at && typeof file === "string" ? { kind: sel.at.kind, file, from: sel.at.from, to: sel.at.to } : { kind: "part", part: sel.path };
}

export function createEditHost(iframe: HTMLIFrameElement, transport: DevTransport, currentSlide: () => number, opts: EditHostOptions = {}): EditHost {
  const listeners = new Set<(v: EditView) => void>();
  let v: EditView = { on: false, ready: false, session: null, selection: null, saving: null, notice: null, noted: null, canUndo: false, canRedo: false, part: null, block: null, layoutPart: null, heading: null, many: null, dragging: false, menu: null, sheet: false };
  /** The layout part the page selected: the only one a drag or the bar may change. */
  let selectedPart: string | null = null;
  /** Where the page last said the selected parts are on the canvas, by path. */
  let boxes: { slide: number; at: Record<string, CanvasBox> } | null = null;
  /** What the page selected or picked: the only parts a drag from it may change. */
  let selected: BlockTarget | null = null;
  let picked: Extract<LayoutTarget, { kind: "sized" }> | null = null;
  let marks = false;
  /** The text being typed in is a bullet's text, its second line, or an MDX item under
   *  another (it takes the list keys). */
  let listText: "item" | "detail" | "nested" | null = null;
  /** Words said once in this tab (a list key the slide does not take, pressed again). */
  const toldOnce = new Set<string>();
  /** A step: its inverse, the slide it was made on, what was selected before and after. */
  type Step = { file: string; splices: Splice[]; slide: number; before: Place | null; after: Place | null; group?: string };
  const undo: Step[] = [];
  const redo: Step[] = [];
  /** What is selected now, as the page can select it again. */
  const placeNow = (): Place | null => {
    if (v.many && v.many.names.length >= 2) return manyPick(v.many.names);
    const pick: Pick | null = selected ?? (selectedPart ? { kind: "part", part: selectedPart } : picked);
    if (!pick) return null;
    return v.session?.range ? { pick, text: v.session.range } : { pick };
  };
  const pushStep = (file: string, inverse: Splice[], after?: Place | null, before: Place | null = placeNow(), group?: string) => {
    undo.push({ file, splices: inverse, slide: currentSlide(), before, after: after === undefined ? before : after, ...(group !== undefined ? { group } : {}) });
    if (undo.length > 200) undo.shift();
    redo.length = 0;
  };
  /** Every undo and redo step of a file goes (it changed in a way no step fits). */
  const dropSteps = (file: string) => {
    for (const stack of [undo, redo]) {
      const kept = stack.filter((s) => s.file !== file);
      stack.length = 0;
      stack.push(...kept);
    }
    if (fresh && fresh.step.file === file) fresh = null;
  };
  /** The page's newest ask to type in a text (its seq): the only one it opens. A double
   *  click asks twice, and the answers can come back in either order; the older one
   *  taken as the session would refuse every save of the text the page opened and
   *  never see its end. 0 once the page was told to let go of what it asked. */
  let textPick = 0;
  /** Run once the text being edited is saved and let go (or after a moment). */
  let afterEnd: { run: () => void; timer: ReturnType<typeof setTimeout> } | null = null;
  const afterSave = (run: () => void) => {
    // One asked for before still waits: both run (an Undo pressed twice is two steps).
    const before = afterEnd?.run;
    if (afterEnd) clearTimeout(afterEnd.timer);
    const all = before
      ? () => {
          before();
          run();
        }
      : run;
    afterEnd = {
      run: all,
      timer: setTimeout(() => {
        afterEnd = null;
        all();
      }, 800),
    };
    textPick = 0;
    post({ type: "edit-stop" });
  };
  /** Every change to the history (Undo, Redo, a fresh text box taken back) runs here, one
   *  after the other. A key pressed while one is on its way waits its turn: a Redo pressed
   *  right after an Undo, before the server's answer to it came back, finds the step the
   *  Undo put on the redo stack instead of an empty one. */
  let history: Promise<void> = Promise.resolve();
  /** History changes queued or running: Undo and Redo keys are taken meanwhile. */
  let historyBusy = 0;
  const queueHistory = (run: () => Promise<void>): Promise<void> => {
    historyBusy++;
    const next = history
      .then(run)
      .catch(() => {})
      .finally(() => {
        historyBusy--;
        set({});
      });
    history = next;
    return next;
  };
  /** Undo and redo: typing not saved yet is saved first, then the step goes (a typing
   *  session's saves in one text are one step). */
  const undoOrRedo = (fromRedo: boolean) => {
    // The page is asked to save at once, the step goes in its turn.
    const typed = v.session ? new Promise<void>((done) => afterSave(done)) : null;
    void queueHistory(async () => {
      if (typed) await typed;
      await runUndo(fromRedo);
    });
  };
  /** The one selection value, from what the page picked and the server accepted. */
  const selectionNow = (): Selection | null => {
    if (!v.on) return null;
    if (v.many) return { slide: v.many.slide, items: v.many.names };
    const pick: Pick | null = selected ?? (selectedPart ? { kind: "part", part: selectedPart } : picked);
    const items = pick ? [pickPath(pick)] : [];
    const slide = currentSlide();
    if (v.session) return { slide, items, text: { path: items[0] ?? LOOSE_TEXT, from: v.session.range?.from ?? 0, to: v.session.range?.to ?? 0 } };
    return items.length ? { slide, items } : null;
  };
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  let marksTimer: ReturnType<typeof setTimeout> | undefined;
  let followTimer: ReturnType<typeof setTimeout> | undefined;
  /** The clips handed to the page to write in its own copy and cut events: the selected
   *  part's (by the slide, the part and the clip, so a change sends it again) and the
   *  words selected in the text being typed. */
  let clipSeq = 0;
  let partOut: { id: number; key: string; clip: Clip | null } | null = null;
  let wordsOut: { id: number; clip: Clip } | null = null;
  const set = (next: Partial<EditView>) => {
    v = { ...v, ...next, canUndo: undo.length > 0, canRedo: redo.length > 0 };
    v = { ...v, selection: selectionNow() };
    syncClip();
    for (const l of listeners) l(v);
  };
  const post = (m: EditorEditMessage) => iframe.contentWindow?.postMessage({ source: DEV_EDIT_SHELL, ...m }, location.origin);
  /** The page writes the selected part's clip on a copy (a key pressed there lets only the
   *  page's own window write the clipboard in every browser): sent whenever it changes. */
  function syncClip() {
    const mn = v.on && v.many ? v.many : null;
    if (mn) {
      // Several selected: the clip of all of them, bound to their names. While it is on
      // its way, none: the page lets go of a clip it kept for the same names before (they
      // may lie elsewhere now), and a copy goes to this side, which waits for the clip.
      const key = `${mn.slide}\n${mn.names.join(" ")}\n${mn.clip === undefined ? "?" : mn.clip ? JSON.stringify(mn.clip) : ""}`;
      if (partOut?.key === key) return;
      partOut = { id: ++clipSeq, key, clip: mn.clip ?? null };
      post(clipMessage(partOut.id, mn.slide, { items: mn.names.slice() }, mn.clip ?? null));
      return;
    }
    const p = v.on && !v.many && v.layoutPart && selectedPart === v.layoutPart.name ? v.layoutPart : null;
    if (!p) return;
    const slide = currentSlide();
    const key = `${slide}\n${p.name}\n${p.clip ? JSON.stringify(p.clip) : ""}`;
    if (partOut?.key === key) return;
    partOut = { id: ++clipSeq, key, clip: p.clip };
    post(clipMessage(partOut.id, slide, { part: p.name }, p.clip));
  }
  /** When the page's keys last started a command that changes the source. */
  const keyTimes: number[] = [];
  const mac = isMac();
  const saved = () => {
    set({ saving: "saved" });
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => v.saving === "saved" && set({ saving: null }), 2500);
  };
  const ask = async (body: Record<string, unknown>): Promise<Answer> => {
    if (!transport.handEdit) return { ok: false, words: "Editing by hand needs a newer dev server." };
    try {
      return (await transport.handEdit(body)) as Answer;
    } catch (err) {
      return { ok: false, words: err instanceof Error ? err.message : String(err) };
    }
  };
  const words = (a: Answer) => (typeof a.words === "string" ? a.words : "This change could not be saved.");
  /** A refused click's notice: the dev server's words, and for a locked part what a note
   *  for the agent needs (the reason by its key, from the refusal's code). Null for a
   *  click refused as stale that the hover named nothing on: the slide is behind its
   *  file, and the page asks again once it caught up. A chart drawn in code is refused
   *  as stale too (found nowhere at the size it shows); the hover named it locked, so
   *  its click gives that reason and the note. */
  const refusedNotice = (a: Answer, what: HitWhat, slide: number, box: EditBox | undefined): EditView["notice"] => {
    const why = isRefusalCode(a.code) ? clickLock(what, a.code, lastLocks?.slide === slide ? lastLocks : null) : null;
    if (a.code === "stale" && !why) return null;
    // A locked part: the reason the hover gave, from the same table.
    return { text: why ? LOCK_WORDS[why] : words(a), ...(why && box ? { note: { slide, box, why } } : {}) };
  };

  const runUndo = async (fromRedo: boolean) => {
    const stack = fromRedo ? redo : undo;
    const group = stack[stack.length - 1]?.group;
    let last: Step | null = null;
    // The step on top, and the steps under it of its group, newest first.
    while (stack.length > 0) {
      const item = stack[stack.length - 1]!;
      if (last && (group === undefined || item.group !== group)) break;
      stack.pop();
      const a = await ask({ action: "ops", undo: { file: item.file, splices: item.splices } });
      if (a.ok !== true || !Array.isArray(a.inverse)) {
        if (a.code === "stale") {
          // The file changed since in a way this tab did not make (the agent, an IDE, a
          // Revert): none of its steps fits it any more, so they all go, and the person
          // is told once instead of at every later Undo.
          dropSteps(item.file);
          set({ notice: { text: `${fromRedo ? "That edit cannot be redone" : "That edit cannot be undone"}: ${item.file} changed since. Undo and Redo start over for that file.` } });
        } else {
          // Refused for now (the agent is changing the deck): the step stays for later.
          stack.push(item);
          set({ notice: { text: typeof a.words === "string" ? a.words : fromRedo ? "That edit cannot be redone now." : "That edit cannot be undone now." } });
        }
        break;
      }
      (fromRedo ? undo : redo).push({ ...item, splices: a.inverse as Splice[] });
      last = item;
    }
    if (!last) return set({});
    saved();
    // Back on the slide of the change, with what it changed selected (the words of a
    // mark too; typing selects its part); the page holds it until that slide shows.
    if (last.slide !== currentSlide()) opts.goto?.(last.slide);
    const place = fromRedo ? last.after : last.before;
    // Several selected before (or after) the change: selected together again.
    if (place?.items && place.items.length >= 2) await selectItems(place.items, last.slide);
    else if (place) {
      if (v.many) set({ many: null });
      post({ type: "edit-select", slide: last.slide, pick: place.pick, ...(place.text && last.group === undefined ? { text: place.text } : {}) });
    }
    // The selected layout part's bar shows its styles as the file has them now.
    if (selectedPart) void refreshPart(selectedPart, currentSlide());
    else if (v.many) filesChanged();
  };

  /** A mark asked for on the text being edited: it goes once the page sent the text and
   *  its selection for this `keep` (its answer to edit-stop with keep). */
  let pendingMark: PendingText | null = null;
  /** The text being typed in changed on disk while the person typed (the page keeps
   *  their text and saves nothing over it until they choose). */
  let conflict: TextConflict | null = null;
  /** This tab's last copy: what the bar's and the menu's Paste use. */
  let lastCopy: Clip | null = null;
  /** A copy still waiting for its clip: a paste goes after it, with what it copied. */
  let copying: Promise<void> | null = null;
  /** The text box the text being typed in belongs to (its session), if it is one. */
  let sessionBox: { session: number; path: string } | null = null;
  /** A text box this tab just put on the slide (its insert still the step on top of the
   *  undo stack): taken back again when typing in it ends with nothing typed. */
  let fresh: { path: string; step: Step } | null = null;
  /** The placing cursor out on the page: what a click there puts on the slide. */
  let placing: { kind: PlaceKind; slide: number; w: number; h: number } | null = null;
  const cancelPlace = () => {
    if (!placing) return;
    placing = null;
    post({ type: "edit-place", arm: null });
    set({ notice: null });
  };
  let keepSeq = 0;
  const format = (action: BarAction) => {
    if (!v.session) return;
    pendingMark = { keep: ++keepSeq, action, ...(v.session.range ? { range: v.session.range } : {}) };
    post({ type: "edit-stop", keep: pendingMark.keep });
  };
  const chooseConflict = (use: "mine" | "theirs") => {
    const k = conflict;
    if (!k) return;
    conflict = use === "mine" ? { ...k, mine: true } : null;
    post({ type: "edit-conflict", session: k.session, use, theirs: k.theirs });
    set({ notice: null });
  };
  const request = (slideIndex: number, req: EditRequest) => ask({ action: "ops", slideIndex, request: req });
  /** What the slides still hold of their layouts' words, from the files on disk: the
   *  page dims those texts in Edit mode. (`slide`: one slide's only.) */
  type Marks = Array<{ slide: number; placeholders: Array<{ part: string; text: string }>; empty: Array<{ op: "remove"; path: string }> }>;
  const readMarks = async (slide?: number): Promise<Marks> => {
    const a = (await ask({ action: "marks", ...(slide === undefined ? {} : { slideIndex: slide }) })) as Answer & { slides?: unknown };
    return a.ok === true && Array.isArray(a.slides) ? (a.slides as Marks) : [];
  };
  let marksSeq = 0;
  const refreshMarks = async () => {
    if (!v.on) return;
    const seq = ++marksSeq;
    const all = await readMarks();
    if (seq !== marksSeq || !v.on) return;
    for (const m of all) post({ type: "edit-marks", slide: m.slide, placeholders: m.placeholders });
  };
  /** A text the slide may leave out whose words were all deleted goes again once typing
   *  in it ends, as a change of its own. */
  const dropEmptyTexts = async (slide: number) => {
    const m = (await readMarks(slide))[0];
    if (m && m.empty.length > 0 && v.on && currentSlide() === slide) await listOp({ kind: "ops", ops: m.empty });
  };

  /** A text box left with no words when typing in it ends goes, as one undo step with
   *  its last typing; one just put on the slide and left as it came (nothing typed) is
   *  taken back with its insert, so Undo has nothing to take back for it. */
  const dropEmptyBox = (path: string, session: number, slide: number) => queueHistory(() => takeBackBox(path, session, slide));
  const takeBackBox = async (path: string, session: number, slide: number) => {
    const a = (await ask({ action: "box", slideIndex: slide, path })) as Answer & { left?: unknown };
    if (a.ok !== true || (a.left !== "blank" && a.left !== "start") || !v.on || currentSlide() !== slide) return;
    const top = undo[undo.length - 1];
    if (a.left === "start") {
      const f = fresh;
      if (!f || f.path !== path || !top || f.step !== top) return;
      fresh = null;
      // Off the stack before the file goes back: nothing else takes this step meanwhile.
      undo.pop();
      const r = await ask({ action: "ops", undo: { file: top.file, splices: top.splices } });
      if (r.ok !== true) {
        undo.push(top);
        set({});
        return;
      }
    } else {
      const r = await request(slide, { kind: "ops", ops: [{ op: "remove", path }] });
      if (r.ok !== true) return;
      // With the typing that emptied it: one Undo brings the box back with its words.
      const typing = top?.group !== undefined && top.group.startsWith(`typing:${session}:`) ? top.group : undefined;
      if (typeof r.file === "string" && Array.isArray(r.inverse) && r.inverse.length > 0) pushStep(r.file, r.inverse as Splice[], null, undefined, typing);
      fresh = null;
    }
    if (selectedPart === path) {
      selectedPart = null;
      post({ type: "edit-select", pick: null });
      set({ layoutPart: null, part: null });
    }
    saved();
  };

  const onMessage = async (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow || e.origin !== location.origin) return;
    const m = readFrameEdit(e.data, DEV_EDIT_FRAME);
    if (!m) return;
    if (m.type === "edit-ready") {
      set({ ready: true });
      if (v.on) post({ type: "edit-mode", on: true, blocks: true, layout: true, keys: boundKeys() });
      void refreshMarks();
      return;
    }
    if (!v.on) return;
    const slide = currentSlide();
    if (m.type === "edit-hit") return onHit(m, slide);
    if (m.type === "edit-survey") return onSurvey(m);
    if (m.type === "edit-text") return onText(m, slide);
    if (m.type === "edit-copy") {
      // The page wrote this side's clip in its copy or cut event (a real key there means
      // the frame has the focus): said and kept as the last copy, a cut takes it out.
      if (document.activeElement !== iframe) return;
      if (wordsOut && m.id === wordsOut.id) {
        lastCopy = wordsOut.clip;
        return;
      }
      if (!partOut || (m.id === partOut.id && !partOut.clip)) return;
      if (m.cut) {
        const now = Date.now();
        while (keyTimes.length && now - keyTimes[0]! >= KEY_WINDOW_MS) keyTimes.shift();
        if (keyTimes.length >= KEY_BURST) return;
        keyTimes.push(now);
      }
      // A clip this side sent for an earlier selection: what is selected now is copied
      // here instead (and written over what the page wrote).
      if (m.id !== partOut.id) return void copyOrCut(m.cut ? "cut" : "copy");
      if (partOut.clip) copyOrCut(m.cut ? "cut" : "copy", partOut.clip);
      return;
    }
    if (m.type === "edit-drag") return onDrag(m, slide);
    if (m.type === "edit-place") {
      const pl = placing;
      if (m.phase === "cancel") {
        if (pl) {
          placing = null;
          set({ notice: null });
        }
        return;
      }
      // Only for the cursor this side put out, on the slide shown, once.
      if (!pl || m.slide !== slide || pl.slide !== slide || pl.kind === "picture") return;
      placing = null;
      set({ notice: null });
      void listOp({ kind: "ops", ops: [{ op: "insert", list: "layer", value: newItem(pl.kind, m.at, m.size) }] });
      return;
    }
    if (m.type === "edit-key") {
      // Only while the deck's frame has the focus: a real key in the page means it
      // has, so a key posted at any other time is deck code's, and dropped.
      if (document.activeElement !== iframe) return;
      // A paste on the slide: what the page was handed, read here as any clipboard is,
      // onto this side's own selection, within the page's budget.
      if (m.clip) {
        const now = Date.now();
        while (keyTimes.length && now - keyTimes[0]! >= KEY_WINDOW_MS) keyTimes.shift();
        if (keyTimes.length >= KEY_BURST) return;
        keyTimes.push(now);
        return pasteClip(readClip(m.clip, lastCopy ? { clip: lastCopy } : null));
      }
      runKey({ key: m.key, code: m.code, ctrlKey: m.ctrl, metaKey: m.meta, altKey: m.alt, shiftKey: m.shift }, "page", { typing: m.typing, unsaved: m.unsaved });
    } else if (m.type === "edit-box") {
      // Only where the bar goes: what is selected stays as the page last asked.
      // The heading counts even before the selected part's answer is back, which can
      // come after the page's one report of where things are.
      if (m.slide === slide) set({ heading: m.heading, ...(v.layoutPart ? { layoutPart: { ...v.layoutPart, box: m.box } } : {}) });
      // Where the selected parts are on the canvas: only read for the parts this shell
      // selected (Align and Distribute look them up by path).
      boxes = m.parts?.length ? { slide: m.slide, at: Object.fromEntries(m.parts.map((b) => [b.part, canvasBoxOf(b)])) } : null;
    }
  };

  /** What is selected now, as parts of a layout by name (what Shift+click and a box add to). */
  function heldNow(slide: number): Selection | null {
    const items = v.many?.names ?? (selectedPart ? [selectedPart] : []);
    return items.length ? { slide, items: items.filter((p) => selectable(p)) } : null;
  }
  /** Parts of the slide as their file states them now (those it has as parts it can change by hand). */
  async function partViews(names: readonly string[], slide: number): Promise<Array<NonNullable<EditView["many"]>["parts"][number]>> {
    const answers = await Promise.all(names.map((name) => ask({ action: "hit", slideIndex: slide, what: { kind: "part", part: name } })));
    const out: Array<NonNullable<EditView["many"]>["parts"][number]> = [];
    answers.forEach((answer, i) => {
      const a = { ...answer, ...(((answer as { part?: object }).part) ?? {}) } as Answer & { text?: unknown; noun?: unknown; figure?: unknown; list?: unknown; current?: Record<string, unknown>; clip?: unknown; copyWhy?: unknown };
      if (a.ok !== true) return;
      const c = a.current ?? {};
      const str = (x: unknown) => (typeof x === "string" ? x : undefined);
      out.push({ name: names[i]!, noun: typeof a.noun === "string" ? a.noun : "this part", text: a.text === true, figure: null, list: readListState(a.list), clip: null, copyWhy: null, current: { tone: str(c.tone), size: str(c.size), align: str(c.align), bold: c.bold === true, italic: c.italic === true, hidden: c.hidden === true, moved: c.moved === true } });
    });
    return out;
  }
  /** Select these parts: none, one (the page selects it as a click would, and the server
   *  checks it again), or several (a frame on each), with their views where known. */
  async function selectItems(items: string[], slide: number, known: NonNullable<EditView["many"]>["parts"] = []) {
    if (items.length === 0) {
      selectedPart = null;
      post({ type: "edit-select", pick: null });
      return set({ many: null, layoutPart: null, part: null });
    }
    if (items.length === 1) {
      set({ many: null });
      post({ type: "edit-select", slide, pick: { kind: "part", part: items[0]! } });
      return;
    }
    const have = new Map([...(v.many?.parts ?? []), ...(v.layoutPart ? [v.layoutPart] : []), ...known].map((x) => [x.name, x]));
    const missing = items.filter((n) => !have.has(n));
    for (const x of missing.length ? await partViews(missing, slide) : []) have.set(x.name, x);
    const parts = items.map((n) => have.get(n)).filter((x): x is NonNullable<typeof x> => !!x).map(({ box: _box, ...rest }: NonNullable<EditView["many"]>["parts"][number] & { box?: unknown }) => rest);
    if (parts.length < 2) return selectItems(parts.map((x) => x.name), slide);
    selected = null;
    picked = null;
    selectedPart = null;
    const names = parts.map((x) => x.name);
    post({ type: "edit-select", slide, items: names });
    set({ many: { slide, names, parts }, layoutPart: null, part: null, block: null, session: null, notice: { text: `${COUNT[names.length] ?? names.length} parts selected. Shift+click adds or takes one out, Esc lets go.` } });
    void manyClip();
  }
  /** The clip of the parts selected together, from their file on disk (what a copy of
   *  them writes), or why they do not copy together. */
  function manyClip(): Promise<void> {
    const mn = v.many;
    if (!mn) return Promise.resolve();
    const loading = (async () => {
      const a = (await ask({ action: "clip", slideIndex: mn.slide, paths: mn.names })) as Answer & { clip?: unknown; why?: unknown };
      const now = v.many;
      if (!now || now.slide !== mn.slide || now.names.join(" ") !== mn.names.join(" ")) return;
      const clip = a.ok === true && a.clip && typeof a.clip === "object" ? readClipJson({ ...(a.clip as object), liebstoeckel: 1 }) : null;
      set({ many: { slide: now.slide, names: now.names, parts: now.parts, clip, copyWhy: clip ? null : typeof a.why === "string" ? a.why : CLIP_WORDS.many } });
    })();
    // Kept with the selection: a copy pressed before the answer waits for it.
    set({ many: { ...mn, loading } });
    return loading;
  }
  /** Align and Distribute: each selected part moved by its own amount, as one undo step;
   *  the selection stays. Only parts this shell selected, on the slide shown. */
  async function placeChange(moves: PlaceMove[], done?: string): Promise<string | null> {
    const slide = currentSlide();
    const selected = v.many && v.many.slide === slide ? v.many.names : selectedPart ? [selectedPart] : [];
    const paths = moves.map((m) => m.path);
    if (paths.length === 0 || !paths.every((p) => selected.includes(p))) return "Select the parts again.";
    set({ saving: "saving" });
    const a = (await request(slide, { kind: "many", paths, change: { kind: "place", moves } })) as Answer & { many?: { applied?: unknown; skipped?: unknown } };
    if (a.ok !== true) {
      set({ saving: null, notice: { text: words(a) } });
      return words(a);
    }
    // The selection stays: Undo and Redo select the same parts.
    if (typeof a.file === "string" && Array.isArray(a.inverse) && a.inverse.length > 0) pushStep(a.file, a.inverse as Splice[]);
    saved();
    const applied = typeof a.many?.applied === "number" ? a.many.applied : 0;
    const skipped = typeof a.many?.skipped === "number" ? a.many.skipped : 0;
    const told = skipped > 0 ? `Moved ${(COUNT[applied] ?? applied).toString().toLowerCase()} of the ${(COUNT[applied + skipped] ?? applied + skipped).toString().toLowerCase()} parts. The others are set in code and stay where they are.` : (done ?? null);
    set({ notice: told ? { text: told } : null });
    return null;
  }

  /** One change to all the selected parts (or `paths` of them), as one undo step. */
  async function manyChange(change: ManyChange, paths?: readonly string[]): Promise<string | null> {
    const mn = v.many;
    const slide = currentSlide();
    if (!mn) return "Select the parts again.";
    // Selected on another slide than the one shown now: let go, nothing changes.
    if (mn.slide !== slide) {
      set({ many: null });
      return "Select the parts again.";
    }
    set({ saving: "saving" });
    const a = (await request(slide, { kind: "many", paths: [...(paths ?? mn.names)], change })) as Answer & { many?: { selection?: unknown; applied?: unknown; skipped?: unknown } };
    if (a.ok !== true) {
      set({ saving: null, notice: { text: words(a) } });
      return words(a);
    }
    const r = a.many;
    const sel = Array.isArray(r?.selection) ? r.selection.filter((x): x is string => typeof x === "string" && selectable(x)) : mn.names;
    // Undo selects them again; Redo what the change selected.
    if (typeof a.file === "string" && Array.isArray(a.inverse) && a.inverse.length > 0) pushStep(a.file, a.inverse as Splice[], manyPick(sel));
    saved();
    const applied = typeof r?.applied === "number" ? r.applied : 0;
    const skipped = typeof r?.skipped === "number" ? r.skipped : 0;
    const told = typeof a.words === "string" ? a.words : skipped > 0 ? `Changed ${(COUNT[applied] ?? applied).toString().toLowerCase()} of the ${(COUNT[applied + skipped] ?? applied + skipped).toString().toLowerCase()} selected parts. The others do not take this.` : null;
    // The parts afterwards, read again (their styles now; a Duplicate's copies).
    set({ many: null });
    await selectItems(sel, slide, sel.length >= 2 ? await partViews(sel, slide) : []);
    set({ notice: told ? { text: told } : null });
    return null;
  }

  /** The page's survey of the slide it shows: which of its parts cannot be changed by
   *  hand and why, asked of the dev server (only the newest survey is answered). */
  let surveyAsked = 0;
  /** The page's last survey, answered again when the files change (a change in code can
   *  leave the slide's elements as they were, so the page would not ask again). */
  let lastSurvey: Extract<FrameEditMessage, { type: "edit-survey" }> | null = null;
  let surveyTimer: ReturnType<typeof setTimeout> | undefined;
  /** What the page was last told is locked: a refused click gives the reason the hover gave. */
  let lastLocks: (LastLocks & { slide: number }) | null = null;
  async function onSurvey(m: Extract<FrameEditMessage, { type: "edit-survey" }>, again = false) {
    lastSurvey = m;
    const asked = ++surveyAsked;
    const a = (await ask({ action: "locks", slideIndex: m.slide, targets: m.targets, ...(again ? { again: true } : {}) })) as Answer & { locks?: unknown; keep?: unknown };
    if (asked !== surveyAsked || !v.on || a.ok !== true || !Array.isArray(a.locks)) return;
    const locks = (a.locks as Array<{ i?: unknown; why?: unknown }>).flatMap((l) => (l && typeof l.i === "number" && Number.isInteger(l.i) && l.i >= 0 && isLockKey(l.why) ? [{ i: l.i, why: l.why }] : []));
    const keep = Array.isArray(a.keep) ? (a.keep as unknown[]).filter((i): i is number => typeof i === "number" && Number.isInteger(i) && i >= 0) : [];
    const was = lastLocks?.slide === m.slide && lastLocks.targets === m.targets ? lastLocks.locks : [];
    lastLocks = { slide: m.slide, targets: m.targets, locks: [...locks, ...was.filter((l) => keep.includes(l.i))] };
    post({ type: "edit-locks", slide: m.slide, seq: m.seq, locks, ...(keep.length ? { keep } : {}) });
  }

  /** What a click on the slide picked, asked of the dev server. */
  async function onHit(m: Extract<FrameEditMessage, { type: "edit-hit" }>, slide: number) {
    if (m.how === "context") {
      // A right click on the slide: the page selected what is under the pointer first
      // and names only the place. The menu is the shell's, drawn from what it has
      // accepted as selected, and only for the frame that has the focus.
      if (document.activeElement !== iframe || m.slide !== slide) return;
      menuCanvas = m.canvas ?? null;
      set({ menu: m.at, sheet: false });
      return;
    }
    if (m.how === "marquee") {
      // A box over the slide, or Select all: what of it is selected is decided here,
      // each part read from its file on disk.
      if (m.slide !== slide) return;
      // The part around a list gives way to its bullets in the box.
      const found = withoutContainers(await partViews(marqueeItems(m.parts), slide));
      const next = reduceSelection(heldNow(slide), { type: "marquee", slide, items: found.map((x) => x.name), ...(m.mods.shift ? { add: true } : {}) }).selection;
      if (!found.length && !m.mods.shift) set({ notice: { text: "The box touched no part of a layout. Draw it over the parts to select, or click a part." } });
      return selectItems(next?.items ?? [], slide, found);
    }
    if (m.how === "pick" && m.what.kind === "part" && (m.mods.shift || m.mods.mod)) {
      // Shift, Ctrl or Cmd on a part: it joins the selection or leaves it.
      if (m.slide !== slide) return;
      const [one] = await partViews([m.what.part], slide);
      if (!one) return;
      const next = reduceSelection(heldNow(slide), { type: "toggle", slide, item: m.what.part }).selection;
      return selectItems(next?.items ?? [], slide, [one]);
    }
    // Anything picked alone, or let go, replaces several.
    if (v.many) set({ many: null });
    if (m.how === "none") {
      if (m.of === "part") {
        selected = null;
        picked = null;
        selectedPart = null;
        set({ layoutPart: null, part: null });
      } else {
        selectedPart = null;
        picked = null;
        selected = null;
        set({ part: null, block: null });
      }
      return;
    }
    // The dev shell has no Properties: a double click on a chart asks for nothing here.
    if (m.how === "open") return;
    const what = m.what;
    if (what.kind === "text") {
      textPick = m.seq;
      if (m.slide !== slide) return post({ type: "edit-select", seq: m.seq, ok: false, marks: false, code: "stale" });
      const a = await ask({ action: "hit", slideIndex: slide, what });
      // Asked again since (or let go): the page opens only its newest ask.
      if (textPick !== m.seq) return post({ type: "edit-select", seq: m.seq, ok: false, marks: false });
      const ok = a.ok === true;
      marks = ok && a.marks === true;
      listText = ok && (a.list === "item" || a.list === "detail" || a.list === "nested") ? a.list : null;
      post({ type: "edit-select", seq: m.seq, ok, marks, ...(!ok && a.code === "stale" ? { code: "stale" as const } : {}), ...(listText ? { list: listText } : {}) });
      if (ok) {
        pendingMark = null;
        const tp = what.target.kind === "rich" && typeof what.target.part === "string" && /^layer\./.test(what.target.part) ? what.target.part : null;
        sessionBox = tp ? { session: m.seq, path: tp } : null;
        set({ session: { id: m.seq, box: m.box, bar: barState(marks, null) }, notice: null });
      } else {
        const notice = refusedNotice(a, what, slide, m.box);
        if (notice) set({ notice });
      }
      return;
    }
    if (what.kind === "part") {
      selected = null;
      picked = null;
      if (m.slide !== slide) {
        selectedPart = null;
        return set({ layoutPart: null, part: null });
      }
      // Known at once, so a drag that ends before the answer is still this part's.
      selectedPart = what.part;
      const name = what.part;
      const ok = await refreshPart(name, slide, m.box);
      if (!ok) {
        if (selectedPart === name) selectedPart = null;
        post({ type: "edit-select", seq: m.seq, ok: false, move: false, resize: false });
        return;
      }
      const handles = v.layoutPart?.name === name ? v.layoutPart.layer?.handles : undefined;
      post({ type: "edit-select", seq: m.seq, ok: true, move: true, resize: true, ...(handles ? { handles } : {}) });
      return;
    }
    if (what.kind === "block" || what.kind === "item") {
      selectedPart = null;
      picked = null;
      const target: BlockTarget = { kind: what.kind, file: what.file, from: what.from, to: what.to };
      selected = m.slide === slide ? target : null;
      const noun = blockNoun(what.tag);
      set({ part: selected ? "block" : null, block: selected ? { noun, options: null } : null, ...(selected ? { layoutPart: null } : {}) });
      // What it allows, from the file on disk: moving up or down, deleting.
      if (selected) {
        const a = (await ask({ action: "hit", slideIndex: slide, what })) as Answer & { options?: unknown };
        if (selected === target && v.block) set({ block: { noun, options: readOptions(a) } });
      }
      return;
    }
    if (what.kind !== "sized") return;
    selected = null;
    picked = null;
    selectedPart = null;
    const deny = (notice: EditView["notice"]) => {
      post({ type: "edit-select", seq: m.seq, ok: false, move: false, resize: false });
      set({ part: null, ...(notice ? { notice } : {}) });
    };
    if (m.slide !== slide) return deny(null);
    const a = (await ask({ action: "hit", slideIndex: slide, what })) as Answer & { options?: { move?: unknown; resize?: unknown } };
    if (a.ok !== true) return deny(refusedNotice(a, what, slide, m.box));
    const move = a.options?.move === true;
    const resize = a.options?.resize === true;
    post({ type: "edit-select", seq: m.seq, ok: move || resize, move, resize });
    picked = what;
    set({ part: move ? "moves" : resize ? "resizes" : null, layoutPart: null, notice: null });
  }

  /** The text being edited: its caret, a save (with this side's mark, when it asked for
   *  the text and its selection), its end, or why it cannot be kept. */
  async function onText(m: Extract<FrameEditMessage, { type: "edit-text" }>, slide: number) {
    if (m.phase === "words") {
      // Words selected in the text being typed: their clip, with their marks as the file
      // has them, for the page to write if they are copied.
      if (v.session?.id !== m.session || m.slide !== slide || !marks) return;
      const a = (await ask({ action: "words", slideIndex: slide, target: m.target, a: m.a, b: m.b })) as Answer & { clip?: unknown };
      const clip = a.ok === true && a.clip && typeof a.clip === "object" ? readClipJson({ ...(a.clip as object), liebstoeckel: 1 }) : null;
      if (!clip || v.session?.id !== m.session) return;
      wordsOut = { id: ++clipSeq, clip };
      post(clipMessage(wordsOut.id, slide, { words: { session: m.session, a: m.a, b: m.b } }, clip));
      return;
    }
    // (Whether the text is saved: the drawer has no save line to show it in.)
    if (m.phase === "state") return;
    if (m.phase === "caret") {
      if (v.session?.id === m.session) set({ session: { id: m.session, box: m.box, bar: barState(marks, m), ...(m.from !== undefined && m.to !== undefined ? { range: { from: m.from, to: m.to } } : v.session.range ? { range: v.session.range } : {}) } });
      return;
    }
    if (m.phase === "end") {
      if (v.session?.id === m.session) {
        pendingMark = null;
        // A choice the page can no longer make: the notice keeps the person's text to copy.
        if (conflict?.session === m.session) {
          conflict = null;
          if (v.notice?.conflict) set({ notice: { text: v.notice.text, ...(v.notice.typed ? { typed: v.notice.typed } : {}) } });
        }
        // The text the page could not follow was put back as it ended: its notice is done.
        set({ session: null, ...(v.notice?.text === MISS.mixed ? { notice: null } : {}) });
      }
      if (afterEnd) {
        const w = afterEnd;
        afterEnd = null;
        clearTimeout(w.timer);
        w.run();
      }
      void dropEmptyTexts(slide);
      const box = sessionBox && sessionBox.session === m.session ? sessionBox : null;
      if (box) {
        sessionBox = null;
        void dropEmptyBox(box.path, box.session, slide);
      }
      return;
    }
    if (m.phase === "miss") {
      const k = conflictOf(m);
      if (k && v.session?.id === k.session) conflict = { ...k, ...(conflict?.mine && conflict.theirs === k.theirs ? { mine: true } : {}) };
      set({ notice: { text: MISS[m.why] ?? "This change could not be saved.", ...(m.text ? { typed: m.text } : {}), ...(k && conflict ? { conflict: { theirs: k.theirs } } : {}) } });
      return;
    }
    if (m.phase === "skip") {
      const r = skipText(m, pendingMark);
      pendingMark = r.pending;
      if (r.words) set({ notice: { text: r.words } });
      return;
    }
    if (m.slide !== slide) return post({ type: "edit-result", seq: m.seq, ok: false, code: "invalid" });
    // The editors' shared rules for a save: this side's own request for a mark, once;
    // nothing over a change on disk until the person chose.
    const out = decideTextSave({ save: m, allowed: v.session?.id === m.session ? { id: m.session, marks, list: !!listText } : null, pending: pendingMark, conflict });
    pendingMark = out.pending;
    conflict = out.conflict;
    const decided = out.decision;
    if (decided.kind === "refuse") {
      post({ type: "edit-result", seq: m.seq, ok: false, code: decided.code });
      if (decided.words) set({ notice: { text: decided.words } });
      return;
    }
    if (decided.kind === "nothing") {
      post({ type: "edit-result", seq: m.seq, ok: true, shifts: [] });
      if (decided.say) set({ notice: { text: decided.say } });
      return;
    }
    const { commit, mark, again } = decided;
    // A list key within the page's budget (Up and Down only move the caret: not counted).
    if (commit.list && !MOVE_KEYS.includes(commit.list.key)) {
      const now = Date.now();
      while (keyTimes.length && now - keyTimes[0]! >= KEY_WINDOW_MS) keyTimes.shift();
      if (keyTimes.length >= KEY_BURST) return post({ type: "edit-result", seq: m.seq, ok: false, code: "invalid" });
      keyTimes.push(now);
    }
    set({ saving: "saving" });
    const a = await request(slide, { kind: "text", commit });
    if (a.ok !== true) {
      post({ type: "edit-result", seq: m.seq, ok: false, code: a.code === "stale" || a.code === "busy" ? "stale" : "invalid" });
      set({ saving: null, notice: { text: words(a) } });
      return;
    }
    const list = readListAnswer(a.list);
    const sel = list?.done ? list.selection : null;
    const after: Place | undefined = sel ? { pick: pickOf(sel, a.file), ...(sel.text ? { text: { from: sel.text.from, to: sel.text.to } } : {}) } : undefined;
    const shifts = (Array.isArray(a.shifts) ? a.shifts : []) as Array<[number, number, number]>;
    post({ type: "edit-result", seq: m.seq, ok: true, shifts, ...(list?.done ? { list: "done" as const } : {}), ...(mark ? { mark: true } : {}) });
    // The mark waits for this typing: the text and its selection are asked for again.
    if (again && v.session?.id === m.session) {
      pendingMark = { keep: ++keepSeq, action: again, ...(v.session?.range ? { range: v.session.range } : {}) };
      post({ type: "edit-stop", keep: pendingMark.keep });
    }
    // The selected block around the text grew or moved with it: keep its range true,
    // so a move or delete after the typing names it as the file has it now.
    if (selected && selected.file === a.file) {
      const now = rangeAfter(selected, shifts.map(([from, to, len]) => ({ from, to, insert: " ".repeat(len) })));
      selected = { ...selected, ...now };
    }
    // Typing alone: one step with this session's other saves in the same text.
    const group = !commit.op && !commit.list ? `typing:${m.session}:${a.file}` : undefined;
    if (typeof a.file === "string" && Array.isArray(a.inverse) && a.inverse.length > 0) pushStep(a.file, a.inverse as Splice[], after, undefined, group);
    if (list && !list.done) {
      const w = list.words;
      if (w && !(list.once && toldOnce.has(w))) {
        if (list.once) toldOnce.add(w);
        set({ notice: { text: w } });
      } else set({ notice: null });
    } else set({ notice: list?.done && list.words ? { text: list.words } : decided.say ? { text: decided.say } : null });
    saved();
    if (sel) {
      if (!sel.at) selectedPart = sel.path;
      post({ type: "edit-select", slide, pick: pickOf(sel, a.file), ...(sel.text ? { text: { from: sel.text.from, to: sel.text.to }, expect: sel.text.expect } : {}) });
    }
  }

  /** A drag on the page: its start and end, a part moved or resized, an item dropped at
   *  a new place in its list. */
  async function onDrag(m: Extract<FrameEditMessage, { type: "edit-drag" }>, slide: number) {
    if (m.phase === "start" || m.phase === "end") {
      const box = m.phase === "end" ? m.box : undefined;
      set({ dragging: m.phase === "start", ...(box && v.layoutPart ? { layoutPart: { ...v.layoutPart, box } } : {}) });
      return;
    }
    if (m.phase === "group") {
      // Several parts moved together: only those this side selected, on this slide, a few a second.
      const mn = v.many;
      const now = Date.now();
      while (reorderTimes.length && now - reorderTimes[0]! >= KEY_WINDOW_MS) reorderTimes.shift();
      if (!mn || m.slide !== slide || !m.parts.every((p) => mn.names.includes(p)) || reorderTimes.length >= KEY_BURST) return post({ type: "edit-result", seq: m.seq, ok: false });
      reorderTimes.push(now);
      const why = await manyChange({ kind: "move", dx: m.change.dx, dy: m.change.dy }, m.parts);
      post({ type: "edit-result", seq: m.seq, ok: why === null });
      return;
    }
    if (m.phase === "order") {
      // Only the item the page selected and the server accepted, on this slide, a few a second.
      const known = selectedPart === m.part && m.slide === slide && v.layoutPart?.name === m.part;
      const l = v.layoutPart?.list;
      const now = Date.now();
      while (reorderTimes.length && now - reorderTimes[0]! >= KEY_WINDOW_MS) reorderTimes.shift();
      if (!known || !l || l.index === null || reorderTimes.length >= KEY_BURST) return post({ type: "edit-result", seq: m.seq, ok: false });
      reorderTimes.push(now);
      const why = await listOp({ op: "move", path: `${l.list}.${l.index}`, to: { list: l.list, index: m.to } });
      post({ type: "edit-result", seq: m.seq, ok: why === null });
      return;
    }
    const t = m.target;
    const known =
      t.kind === "block"
        ? !!selected && selected.file === t.file && t.from <= selected.from && selected.to <= t.to
        : t.kind === "part"
          ? selectedPart === t.part
          : !!picked && picked.width === t.width && picked.height === t.height && picked.nth === t.nth && picked.of === t.of;
    if (!known || m.slide !== slide) return post({ type: "edit-result", seq: m.seq, ok: false });
    set({ saving: "saving" });
    const a = await request(slide, { kind: "drag", target: t, change: m.change });
    if (a.ok !== true) {
      post({ type: "edit-result", seq: m.seq, ok: false });
      set({ saving: null, notice: { text: words(a) } });
      return;
    }
    const sel = a.select as { file: string; from: number; to: number } | undefined;
    const size = a.size as { width: number; height: number } | undefined;
    const before = placeNow();
    if (sel && selected) selected = { kind: "block", ...sel };
    if (size && picked) picked = { ...picked, ...size };
    post({ type: "edit-result", seq: m.seq, ok: true, ...(sel ? { select: sel } : {}), ...(size ? { size } : {}) });
    if (typeof a.file === "string" && Array.isArray(a.inverse) && a.inverse.length > 0) pushStep(a.file, a.inverse as Splice[], placeNow(), before);
    set({ notice: null });
    saved();
    if (t.kind === "part") void refreshPart(t.part, slide);
  }

  /** The selected part as its file states it now; null (and a notice) when it cannot
   *  be changed. Following a change on disk (`follow`), only a part the file now builds
   *  in code is let go: a slide half rewritten may lack the part for a moment. */
  async function refreshPart(name: string, slide: number, box?: EditBox, follow = false): Promise<boolean> {
    const answer = (await ask({ action: "hit", slideIndex: slide, what: { kind: "part", part: name } })) as Answer & { part?: { text?: unknown; noun?: unknown; figure?: unknown; list?: unknown; current?: { tone?: string; size?: string; align?: string; bold?: boolean; italic?: boolean; hidden?: boolean; moved?: boolean; z?: unknown; order?: unknown } } };
    // The part as the file states it now, in the answer's own fields.
    const a = { ...answer, ...(answer.part ?? {}) };
    if (selectedPart !== name) return false;
    if (a.ok !== true) {
      if (follow) {
        if (a.code !== "from-code") return false;
        selectedPart = null;
        post({ type: "edit-select", pick: null });
      }
      // Following a change on disk, a slide half rewritten says nothing yet.
      const notice = follow && a.code === "stale" ? null : refusedNotice(a, { kind: "part", part: name }, slide, box);
      set({ layoutPart: null, part: null, ...(notice ? { notice } : {}) });
      return false;
    }
    const c = a.current ?? {};
    const at = box ?? v.layoutPart?.box ?? { x: 0.02, y: 0.02, w: 0, h: 0 };
    const fig = a.figure as { text?: unknown; why?: unknown } | null | undefined;
    const figure: PartFigure | null = fig && typeof fig.text === "string" ? { text: fig.text } : fig && typeof fig.why === "string" ? { why: fig.why } : null;
    const list = readListState((a as { list?: unknown }).list);
    const rawClip = (a as { clip?: unknown }).clip;
    const clip = rawClip && typeof rawClip === "object" ? readClipJson({ ...(rawClip as object), liebstoeckel: 1 }) : null;
    const copyWhy = typeof (a as { copyWhy?: unknown }).copyWhy === "string" ? ((a as { copyWhy: string }).copyWhy) : null;
    const rawLayer = (a as { layer?: unknown }).layer;
    const layer = rawLayer && typeof rawLayer === "object" && typeof (rawLayer as { id?: unknown }).id === "string" ? (rawLayer as LayerView) : undefined;
    const rawFree = (a as { free?: unknown }).free;
    const free = rawFree === null || typeof rawFree === "string" ? { free: rawFree } : {};
    const layoutPart: EditView["layoutPart"] = { name, noun: typeof a.noun === "string" ? a.noun : "this part", text: a.text === true, ...((a as { chart?: unknown }).chart === true ? { chart: true as const } : {}), box: at, figure, list, clip, copyWhy, current: { tone: c.tone, size: c.size, align: c.align, bold: c.bold === true, italic: c.italic === true, hidden: c.hidden === true, moved: c.moved === true, ...(c.z === 1 || c.z === -1 ? { z: c.z } : {}), ...(c.order === null || typeof c.order === "string" ? { order: c.order as string | null } : {}) }, ...(layer ? { layer } : {}), ...free };
    if (v.part === "moves" && JSON.stringify(layoutPart) === JSON.stringify(v.layoutPart)) return true;
    set({ part: "moves", layoutPart });
    return true;
  }

  function filesChanged() {
    clearTimeout(marksTimer);
    marksTimer = setTimeout(() => void refreshMarks(), 200);
    clearTimeout(surveyTimer);
    surveyTimer = setTimeout(() => v.on && lastSurvey && void onSurvey(lastSurvey, true), 200);
    if (v.many) {
      clearTimeout(followTimer);
      followTimer = setTimeout(() => {
        const mn = v.many;
        if (mn && v.on) void partViews(mn.names, currentSlide()).then((parts) => v.many === mn && (parts.length >= 2 ? (set({ many: { slide: mn.slide, names: parts.map((x) => x.name), parts } }), void manyClip()) : void selectItems(parts.map((x) => x.name), currentSlide(), parts)));
      }, 150);
      return;
    }
    if (!selectedPart) return;
    clearTimeout(followTimer);
    // A save comes as a burst of writes: read the part once it has settled.
    followTimer = setTimeout(() => {
      if (selectedPart && v.on) void refreshPart(selectedPart, currentSlide(), undefined, true);
    }, 150);
  }

  async function partChange(change: PartChange, said?: string): Promise<string | null> {
    const name = selectedPart;
    const slide = currentSlide();
    if (!name) return "Select the part again.";
    // Placed freely or put back: what is selected afterwards is the text box or the part.
    if (change.kind === "free" || change.kind === "putBack") return listOp({ kind: "part", part: name, change }, said);
    set({ saving: "saving" });
    const a = await request(slide, { kind: "part", part: name, change });
    if (a.ok !== true) {
      // A figure's field shows why, with the typed text kept in it.
      set({ saving: null, ...(change.kind === "figure" ? {} : { notice: { text: words(a) } }) });
      return words(a);
    }
    if (typeof a.file === "string" && Array.isArray(a.inverse) && a.inverse.length > 0) pushStep(a.file, a.inverse as Splice[]);
    set({ notice: null });
    saved();
    await refreshPart(name, slide);
    return null;
  }

  /** Move the selected MDX block or list item up or down, or delete it: one undo
   *  step, the moved one selected again at its new place. */
  async function blockAction(action: BlockAction) {
    const target = selected;
    if (!target || !v.on) return;
    const noun = v.block?.noun ?? "part";
    const slide = currentSlide();
    set({ saving: "saving" });
    const a = (await request(slide, { kind: "block", target, action })) as Answer & { select?: unknown };
    if (a.ok !== true) {
      set({ saving: null, notice: { text: words(a) } });
      return;
    }
    const sel = a.select as { file?: unknown; from?: unknown; to?: unknown; kind?: unknown } | undefined;
    const at: BlockTarget | null = sel && typeof sel.file === "string" && typeof sel.from === "number" && typeof sel.to === "number" && (sel.kind === "block" || sel.kind === "item") ? { kind: sel.kind, file: sel.file, from: sel.from, to: sel.to } : null;
    const before = placeNow();
    if (typeof a.file === "string" && Array.isArray(a.inverse) && a.inverse.length > 0) pushStep(a.file, a.inverse as Splice[], at ? { pick: at } : null, before);
    saved();
    if (action === "delete" || !at) {
      selected = null;
      post({ type: "edit-select", pick: null });
      const said = `${noun.charAt(0).toUpperCase()}${noun.slice(1)} deleted. Undo (${mac ? "Cmd" : "Ctrl"}+Z) brings it back.`;
      set({ part: null, block: null, notice: action === "delete" ? { text: said } : null });
      return;
    }
    // It stays selected at its new place, so it can move again.
    selected = at;
    post({ type: "edit-select", follow: { file: at.file, from: at.from, to: at.to, kind: at.kind } });
    set({ notice: null });
    const o = (await ask({ action: "hit", slideIndex: slide, what: { ...at, tag: "p" } })) as Answer & { options?: unknown };
    if (selected === at) set({ block: { noun, options: readOptions(o) } });
  }

  /** Where on the canvas the slide's menu was opened ("Add here" places there). */
  let menuCanvas: { x: number; y: number } | null = null;

  /** When the page's last reorders were applied (a page cannot flood the history). */
  const reorderTimes: number[] = [];

  async function listOp(op: ListOp | Extract<EditRequest, { kind: "paste" | "duplicate" | "ops" | "part" }>, said?: string): Promise<string | null> {
    const slide = currentSlide();
    set({ saving: "saving" });
    const a = (await request(slide, "kind" in op ? op : { kind: "list", op })) as Answer & { selection?: unknown };
    if (a.ok !== true) {
      set({ saving: null, notice: { text: words(a) } });
      return words(a);
    }
    const sel = readOpSelection(a.selection);
    const before = placeNow();
    // Several pasted at once: all of them selected afterwards.
    const pasted = (a as { many?: { selection?: unknown } }).many?.selection;
    const many = Array.isArray(pasted) && pasted.length >= 2 && pasted.every((x) => typeof x === "string" && selectable(x)) ? (pasted as string[]) : null;
    const after: Place | null = many ? manyPick(many) : sel ? { pick: pickOf(sel, a.file), ...(sel.text ? { text: { from: sel.text.from, to: sel.text.to } } : {}) } : null;
    if (typeof a.file === "string" && Array.isArray(a.inverse) && a.inverse.length > 0) {
      pushStep(a.file, a.inverse as Splice[], after, before);
      // A new text box: taken back again if nothing is typed in it.
      const one = "kind" in op && op.kind === "ops" && op.ops.length === 1 ? op.ops[0] : null;
      fresh = one && one.op === "insert" && "list" in one && one.list === "layer" && (one.value as { kind?: unknown } | undefined)?.kind === "text" && sel && /^layer\./.test(sel.path) ? { path: sel.path, step: undo[undo.length - 1]! } : null;
    }
    const told = said ?? (typeof a.words === "string" ? a.words : null);
    set({ notice: told ? { text: told } : null });
    saved();
    if (many) {
      await selectItems(many, slide);
      if (told) set({ notice: { text: told } });
      return null;
    }
    // What the change selects (the new bullet with its text to type in, the one in a
    // deleted one's place), once the slide shows it.
    if (sel) {
      if (!sel.at) selectedPart = sel.path;
      post({ type: "edit-select", slide, pick: pickOf(sel, a.file), ...(sel.text ? { text: { from: sel.text.from, to: sel.text.to }, expect: sel.text.expect } : {}) });
    }
    return null;
  }

  /** Copy the selected part to the clipboard, as the file stated it at the last read;
   *  Cut then takes the item out, as one undo step. `written`: the page already wrote
   *  this clip in its own copy or cut event. */
  function copyOrCut(what: "copy" | "cut", written?: Clip): string | null {
    const p = v.layoutPart;
    const fail = (text: string) => (set({ notice: { text } }), text);
    const mn = v.many;
    if (mn && !written && mn.clip === undefined && mn.loading) {
      // Selected a moment ago, their clip still on its way: the copy goes once it is
      // here, and a paste before then waits for it.
      const names = mn.names.join(" ");
      const done = mn.loading.then(() => {
        if (v.many && v.many.slide === mn.slide && v.many.names.join(" ") === names && v.many.clip !== undefined) copyOrCut(what);
      });
      copying = done;
      void done.finally(() => copying === done && (copying = null));
      return null;
    }
    if (mn) {
      // Several parts: together in one clip, keeping their places (or why not).
      const clip = written ?? mn.clip ?? null;
      if (!clip) return fail(mn.copyWhy ?? CLIP_WORDS.many);
      lastCopy = clip;
      if (!written) void writeClip(clip);
      const n = COUNT[mn.names.length] ?? String(mn.names.length);
      if (what === "copy") return (set({ notice: { text: `${n} parts copied.` } }), null);
      void manyChange({ kind: "delete" }).then((why) => why === null && set({ notice: { text: `${n} parts cut. Paste puts them back, on this slide or another.` } }));
      return null;
    }
    if (!p || selectedPart !== p.name) return fail(selected ? "Copy and paste of whole parts work on slides made from a layout. Click into a text to copy its words." : CLIP_WORDS.select);
    if (!p.clip) return fail(p.copyWhy ?? CLIP_WORDS.notHere);
    lastCopy = written ?? p.clip;
    // Written at once, while the key that asked for it lets this window write.
    if (!written) void writeClip(p.clip);
    const noun = p.noun.charAt(0).toUpperCase() + p.noun.slice(1);
    if (what === "copy") return (set({ notice: { text: `${noun} copied.` } }), null);
    if (p.layer) {
      void listOp({ kind: "ops", ops: [{ op: "remove", path: p.name }] }, `${noun} cut. Paste puts it back, on this slide or another.`);
      return null;
    }
    const l = p.list;
    if (!l || l.index === null || l.piece) return fail(`${noun} stays on the slide: copy it instead.`);
    void listOp({ op: "remove", path: `${l.list}.${l.index}` }, `${noun} cut. Select where it goes and paste.`);
    return null;
  }
  /** Paste onto the selection: at the caret of the text being typed (the page sends its
   *  text and selection first), or onto the selected part. */
  function paste(clip: Clip): string | null {
    if (v.session) {
      const lines = clipLines(clip);
      if ("why" in lines) return (set({ notice: { text: lines.why } }), lines.why);
      pendingMark = { keep: ++keepSeq, paste: lines };
      post({ type: "edit-stop", keep: pendingMark.keep });
      return null;
    }
    const name = selectedPart;
    // A copied text box, picture or shape goes on the slide, whatever is selected.
    if ((clip.kind === "item" || clip.kind === "items") && clip.noun === "layer") return (void listOp({ kind: "paste", path: name ?? "", clip }), null);
    if (!name) {
      const text = selected ? CLIP_WORDS.notLayout : CLIP_WORDS.select;
      return (set({ notice: { text } }), text);
    }
    void listOp({ kind: "paste", path: name, clip });
    return null;
  }
  /** A paste from the page or this window: through the command, on what is selected. */
  function pasteClip(clip: Clip | null) {
    // The clipboard read for it was the one before that copy.
    if (copying) return void copying.then(() => pasteClip(lastCopy));
    if (!clip) return set({ notice: { text: CLIP_WORDS.nothing } });
    const s = state();
    if (!commandView("paste", s).shown) return set({ notice: { text: CLIP_WORDS.select } });
    void Promise.resolve(runCommand("paste", s, actions, { clip })).then((r) => r && "refused" in r && set({ notice: { text: r.refused } }));
  }
  /** A paste in the shell itself (outside its fields), in Edit mode. */
  const onPaste = (e: ClipboardEvent) => {
    if (!v.on) return;
    const t = clipTarget(e);
    if (t?.closest?.("textarea, input, select, [contenteditable=''], [contenteditable='true']")) return;
    e.preventDefault();
    pasteClip(readClip(pasteStrings(e.clipboardData), lastCopy ? { clip: lastCopy } : null));
  };

  window.addEventListener("message", onMessage);
  window.addEventListener("paste", onPaste);

  /** What is selected, in the registry's terms. The shell offers no block actions,
   *  no rail and no assistant of its own. */
  function state(): EditState {
    const sized = (v.part === "moves" || v.part === "resizes") && !v.layoutPart;
    return {
      on: v.on,
      text: v.session?.bar ?? null,
      part: v.layoutPart ? { noun: v.layoutPart.noun, text: v.layoutPart.text, ...(v.layoutPart.chart ? { chart: true } : {}), current: v.layoutPart.current, figure: v.layoutPart.figure, copyWhy: v.layoutPart.clip ? null : (v.layoutPart.copyWhy ?? null), layer: v.layoutPart.layer ?? null, path: v.layoutPart.name, ...(v.layoutPart.free !== undefined ? { free: v.layoutPart.free } : {}) } : null,
      list: v.layoutPart?.list ?? null,
      block: v.part === "block" ? { noun: v.block?.noun ?? "part", options: v.block?.options ?? null, why: v.block?.options ? null : "This part changed since the slide was shown. Click it again in a moment." } : null,
      sized: sized ? { why: null } : null,
      many: v.many ? { items: v.many.parts.map((x) => ({ path: x.name, noun: x.noun, text: x.text, current: x.current, item: !!x.list && x.list.index !== null && !x.list.piece })), deleteWhy: null, copyWhy: v.many.clip ? null : (v.many.copyWhy ?? null) } : null,
      picture: null,
      movable: v.part === "block" || v.part === "moves" || !!v.layoutPart || !!v.many,
      boxes: boxes && boxes.slide === currentSlide() ? boxes.at : null,
      // While a history change is on its way, Undo and Redo are taken and wait their turn;
      // one that finds nothing left by then does nothing.
      canUndo: v.canUndo || historyBusy > 0,
      canRedo: v.canRedo || historyBusy > 0,
      rail: null,
      // Text boxes and shapes go on the slide by hand; pictures are the agent's here (the
      // deck's folder holds them). The server says why a slide takes none.
      host: { nav: !!opts.goto, shortcuts: true, selectAll: true, walk: true, layer: { ok: true }, place: { kind: placing?.kind ?? null } },
    };
  }

  function unselect() {
    selected = null;
    picked = null;
    selectedPart = null;
    post({ type: "edit-select", pick: null, all: true });
    set({ part: null, block: null, layoutPart: null, many: null });
  }

  const actions: EditActions = {
    edit: (ask: EditAsk) => {
      if ("placing" in ask) {
        const p = ask.placing;
        if (p.kind === "picture") return null;
        if (p.now) {
          // The same entry again: at the first free spot beside the content, now.
          if (placing) post({ type: "edit-place", spot: { w: placing.w, h: placing.h } });
          return null;
        }
        placing = { kind: p.kind, slide: currentSlide(), w: p.w, h: p.h };
        post({ type: "edit-place", arm: { kind: p.kind, w: p.w, h: p.h } });
        set({ notice: { text: placeWords(p.kind) } });
        // The page takes the click: the focus goes there.
        iframe.focus();
        return null;
      }
      if ("many" in ask) return manyChange(ask.many);
      if ("place" in ask) return placeChange(ask.place, ask.done);
      if ("mark" in ask) return (format(ask.mark), null);
      if ("block" in ask) return (void blockAction(ask.block), null);
      if ("part" in ask) return partChange(ask.part);
      if ("list" in ask) return listOp(ask.list);
      if ("clip" in ask) return copyOrCut(ask.clip);
      if ("paste" in ask) return paste(ask.paste);
      if ("ops" in ask) return (void listOp({ kind: "ops", ops: ask.ops }), null);
      if ("duplicate" in ask) {
        if (!selectedPart) return CLIP_WORDS.select;
        return listOp({ kind: "duplicate", path: selectedPart });
      }
      // The shell has no picture tools of its own.
      return null;
    },
    lastClip: () => lastCopy,
    tell: (text) => set({ notice: { text } }),
    undo: () => undoOrRedo(false),
    redo: () => undoOrRedo(true),
    nudge: (dx, dy) => post({ type: "edit-preview", nudge: { dx, dy } }),
    stopText: () => {
      textPick = 0;
      post({ type: "edit-stop" });
    },
    unselect,
    cancelPlace,
    leave: () => setOn(false),
    navigate: (dir) => opts.goto?.(Math.max(0, currentSlide() + (dir === "next" ? 1 : -1))),
    shortcuts: () => set({ sheet: !v.sheet, menu: null }),
    selectAll: () => {
      if (v.on && !v.session) post({ type: "edit-select", slide: currentSlide(), every: true });
    },
    walk: (to) => {
      if (v.on && !v.session) post({ type: "edit-select", slide: currentSlide(), walk: to });
    },
  };

  /** Run a key through the router: true when it was the editor's. */
  function runKey(e: KeyLike, from: KeyFrom, more: { typing?: boolean; unsaved?: boolean; field?: boolean } = {}): boolean {
    const r = routeKey(e, { from, mac, state: state(), ...more });
    if (!r || typeof r !== "object") return false;
    if (r.disabled) {
      // Said where the bar's words go, except for keys that are off most of the time.
      if (r.command !== "undo" && r.command !== "redo") set({ notice: { text: r.disabled } });
      return true;
    }
    if (from === "page" && command(r.command).changes) {
      const now = Date.now();
      while (keyTimes.length && now - keyTimes[0]! >= KEY_WINDOW_MS) keyTimes.shift();
      if (keyTimes.length >= KEY_BURST) return true;
      keyTimes.push(now);
    }
    void runCommand(r.command, state(), actions, { key: r.key });
    return true;
  }

  function setOn(on: boolean) {
    if (on === v.on) return;
    post({ type: "edit-mode", on, blocks: true, layout: true, ...(on ? { keys: boundKeys() } : {}) });
    if (!on) {
      textPick = 0;
      selected = null;
      picked = null;
      selectedPart = null;
      placing = null;
    }
    set({ menu: null, sheet: false, on, session: on ? v.session : null, notice: null, part: on ? v.part : null, block: on ? v.block : null, layoutPart: on ? v.layoutPart : null, many: on ? v.many : null });
    if (on) void refreshMarks();
  }

  return {
    view: () => v,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    setOn,
    refreshPart: async () => (selectedPart ? refreshPart(selectedPart, currentSlide()) : false),
    filesChanged,
    undo: () => undoOrRedo(false),
    redo: () => undoOrRedo(true),
    dismiss: () => set({ notice: null }),
    async noteIt() {
      const n = v.notice?.note;
      if (!n || !transport.saveAnnotation) return;
      // The page's box is in fractions of the frame; the note is pinned in the slide's
      // own space, worked out here from the frame's size.
      const box = stageBoxOf(n.box, iframe.clientWidth, iframe.clientHeight);
      if (!box) return set({ notice: { text: "This part is not on the slide where a note can be pinned. Annotate it with Comment instead." } });
      try {
        const entry = await transport.saveAnnotation(lockNote(n.slide, box, n.why));
        set({ notice: null, noted: { id: entry.id, why: n.why, slide: n.slide, box, text: "" } });
      } catch (err) {
        set({ notice: { text: `The note could not be saved: ${err instanceof Error ? err.message : String(err)}` } });
      }
    },
    async noteMore(text, done = false) {
      const o = v.noted;
      if (!o) return;
      set({ noted: { ...o, text, saving: true } });
      try {
        await transport.saveAnnotation({ id: o.id, ...lockNote(o.slide, o.box, o.why, text) });
        if (v.noted?.id === o.id) set({ noted: done ? null : { ...o, text } });
      } catch (err) {
        if (v.noted?.id === o.id) set({ noted: { ...o, text }, notice: { text: `The note could not be saved: ${err instanceof Error ? err.message : String(err)}` } });
      }
    },
    closeNote: () => set({ noted: null }),
    conflict: chooseConflict,
    closeMenu: () => {
      if (!v.menu) return;
      set({ menu: null });
      iframe.focus();
    },
    closeSheet: () => {
      if (!v.sheet) return;
      set({ sheet: false });
      iframe.focus();
    },
    run: async (id, arg) => {
      // "Add here": where the menu was opened, in canvas pixels.
      if (id.startsWith("insert.") && v.menu) arg = { ...arg, point: menuCanvas ?? { x: Math.round(v.menu.x * 1280), y: Math.round(v.menu.y * 720) } };
      if (v.menu) iframe.focus();
      set({ menu: null });
      const r = await runCommand(id, state(), actions, arg);
      if (r && "refused" in r) set({ notice: { text: r.refused } });
      return r;
    },
    state,
    actions,
    key(e, from = "editor", field = false) {
      // Words selected in the shell itself: Ctrl/Cmd+C and X copy them, as the browser does.
      const words = typeof getSelection === "function" ? getSelection() : null;
      if (from === "editor" && words && !words.isCollapsed && (e.ctrlKey || e.metaKey) && /^[cx]$/i.test(e.key)) return false;
      // A paste in the shell outside its fields: its paste event comes in every browser.
      if (from === "editor" && !field && typeof KeyboardEvent !== "undefined" && e instanceof KeyboardEvent) catchPaste(e, mac);
      // A new item waiting for its place: Enter puts it at the first free spot beside the
      // slide's content (Esc, the escape command, puts it away).
      if (placing && !field && e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        post({ type: "edit-place", spot: { w: placing.w, h: placing.h } });
        e.preventDefault?.();
        return true;
      }
      const taken = runKey(e, from, { field });
      if (taken) e.preventDefault?.();
      return taken;
    },
    destroy() {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("paste", onPaste);
      listeners.clear();
      clearTimeout(savedTimer);
      clearTimeout(followTimer);
      clearTimeout(marksTimer);
      clearTimeout(surveyTimer);
    },
  };
}

/** What a block allows, from the dev server's answer to its hit. */
function readOptions(a: { ok?: unknown; options?: unknown }): { up: boolean; down: boolean; remove: boolean } | null {
  const o = a.options as { up?: unknown; down?: unknown; remove?: unknown } | null | undefined;
  return a.ok === true && o ? { up: o.up === true, down: o.down === true, remove: o.remove === true } : null;
}

/** A list state from the dev server's answer, checked field by field. */
function readListState(v: unknown): ListState | null {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!o || typeof o.list !== "string" || typeof o.count !== "number" || typeof o.noun !== "string") return null;
  const str = (x: unknown) => (typeof x === "string" ? x : null);
  const other = o.other && typeof o.other === "object" ? (o.other as Record<string, unknown>) : null;
  return {
    list: o.list,
    index: typeof o.index === "number" ? o.index : null,
    piece: o.piece === true,
    count: o.count,
    noun: o.noun,
    full: str(o.full),
    last: str(o.last),
    other: other && typeof other.list === "string" && typeof other.words === "string" ? { list: other.list, words: other.words, full: str(other.full) } : null,
    why: str(o.why),
  };
}

/** What a change selects, from the dev server's answer. */
function readOpSelection(v: unknown): OpSelection | null {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!o || typeof o.path !== "string") return null;
  const t = o.text && typeof o.text === "object" ? (o.text as Record<string, unknown>) : null;
  const at = o.at && typeof o.at === "object" ? (o.at as Record<string, unknown>) : null;
  const n = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;
  return {
    path: o.path,
    ...(t && n(t.from) && n(t.to) && typeof t.expect === "string" ? { text: { from: t.from, to: t.to, expect: t.expect } } : {}),
    ...(at && (at.kind === "block" || at.kind === "item") && n(at.from) && n(at.to) ? { at: { kind: at.kind, from: at.from, to: at.to } } : {}),
  };
}
