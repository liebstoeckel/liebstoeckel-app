import { barState, readFrameEdit, type BarAction, type BarState, type EditBox, type EditorEditMessage, type Splice } from "../src/edit";
import type { DevTransport } from "../drawer/bridge";

// Edit mode in the dev shell: the deck's page (the drawer runs the shared edit
// code) makes a clicked text editable and sends what is typed; this side hands
// each request to the dev server, which plans it against the file on disk and
// writes it, and tells the page the answer. Undo walks this tab's own edits back
// through the server, refused where the text changed since.

/** `source` names of the edit messages between the deck's page and the shell. */
export const DEV_EDIT_FRAME = "liebstoeckel-dev-frame";
export const DEV_EDIT_SHELL = "liebstoeckel-dev-shell";

export interface EditView {
  on: boolean;
  /** The page takes Edit mode (the drawer said so). */
  ready: boolean;
  session: { id: number; box: EditBox; bar: BarState } | null;
  saving: "saving" | "saved" | null;
  notice: { text: string; typed?: string } | null;
  canUndo: boolean;
  canRedo: boolean;
}

export interface EditHost {
  view(): EditView;
  subscribe(listener: (v: EditView) => void): () => void;
  setOn(on: boolean): void;
  format(action: BarAction): void;
  undo(): void;
  redo(): void;
  dismiss(): void;
  destroy(): void;
}

type Answer = { ok?: unknown; code?: unknown; words?: unknown; marks?: unknown; file?: unknown; shifts?: unknown; inverse?: unknown };

const MISS: Record<string, string> = {
  code: "This text comes from the slide's code or data. Ask your agent to change it.",
  mixed: "This change crosses formatting, so it cannot be saved by hand. Undo it with Ctrl+Z, or ask your agent.",
  changed: "This text changed on disk just now. Your text is kept; press Enter to save yours instead.",
  lost: "The slide changed while you typed, and your text could not stay on it. Here is what you typed:",
};

export function createEditHost(iframe: HTMLIFrameElement, transport: DevTransport, currentSlide: () => number): EditHost {
  const listeners = new Set<(v: EditView) => void>();
  let v: EditView = { on: false, ready: false, session: null, saving: null, notice: null, canUndo: false, canRedo: false };
  let marks = false;
  const undo: Array<{ file: string; splices: Splice[] }> = [];
  const redo: Array<{ file: string; splices: Splice[] }> = [];
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  const set = (next: Partial<EditView>) => {
    v = { ...v, ...next, canUndo: undo.length > 0, canRedo: redo.length > 0 };
    for (const l of listeners) l(v);
  };
  const post = (m: EditorEditMessage) => iframe.contentWindow?.postMessage({ source: DEV_EDIT_SHELL, ...m }, location.origin);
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

  const runUndo = async (fromRedo: boolean) => {
    const stack = fromRedo ? redo : undo;
    const item = stack.pop();
    if (!item) return;
    const a = await ask({ action: "splices", file: item.file, splices: item.splices });
    if (a.ok !== true || !Array.isArray(a.inverse)) {
      set({ notice: { text: fromRedo ? "That edit cannot be redone: the text changed since." : "That edit cannot be undone: the text changed since." } });
      return;
    }
    (fromRedo ? undo : redo).push({ file: item.file, splices: a.inverse as Splice[] });
    saved();
  };

  const onMessage = async (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow || e.origin !== location.origin) return;
    const m = readFrameEdit(e.data, DEV_EDIT_FRAME);
    if (!m) return;
    if (m.type === "edit-ready") {
      set({ ready: true });
      if (v.on) post({ type: "edit-mode", on: true });
      return;
    }
    if (!v.on) return;
    const slide = currentSlide();
    if (m.type === "edit-begin") {
      if (m.slide !== slide) return post({ type: "edit-allow", seq: m.seq, ok: false, marks: false, code: "stale" });
      const a = await ask({ action: "check", slideIndex: slide, target: m.target });
      const ok = a.ok === true;
      marks = ok && a.marks === true;
      post({ type: "edit-allow", seq: m.seq, ok, marks, ...(!ok && a.code === "stale" ? { code: "stale" as const } : {}) });
      if (ok) set({ session: { id: m.seq, box: m.box, bar: barState(marks, null) }, notice: null });
      else if (a.code !== "stale") set({ notice: { text: words(a) } });
    } else if (m.type === "edit-select") {
      if (v.session?.id === m.session) set({ session: { id: m.session, box: m.box, bar: barState(marks, m) } });
    } else if (m.type === "edit-commit") {
      if (v.session?.id !== m.session || m.slide !== slide) return post({ type: "edit-result", seq: m.seq, ok: false, code: "invalid" });
      set({ saving: "saving" });
      const a = await ask({ action: "commit", slideIndex: slide, commit: m.commit });
      if (a.ok !== true) {
        post({ type: "edit-result", seq: m.seq, ok: false, code: a.code === "stale" || a.code === "busy" ? "stale" : "invalid" });
        set({ saving: null, notice: { text: words(a) } });
        return;
      }
      post({ type: "edit-result", seq: m.seq, ok: true, shifts: (Array.isArray(a.shifts) ? a.shifts : []) as Array<[number, number, number]> });
      if (typeof a.file === "string" && Array.isArray(a.inverse) && a.inverse.length > 0) {
        undo.push({ file: a.file, splices: a.inverse as Splice[] });
        if (undo.length > 50) undo.shift();
        redo.length = 0;
      }
      set({ notice: null });
      saved();
    } else if (m.type === "edit-end") {
      if (m.session === 0) setOn(false);
      else if (v.session?.id === m.session) set({ session: null });
    } else if (m.type === "edit-undo") {
      void runUndo(m.redo);
    } else if (m.type === "edit-miss") {
      set({ notice: { text: MISS[m.why] ?? "This change could not be saved.", ...(m.text ? { typed: m.text } : {}) } });
    }
  };
  window.addEventListener("message", onMessage);

  function setOn(on: boolean) {
    if (on === v.on) return;
    post({ type: "edit-mode", on });
    set({ on, session: on ? v.session : null, notice: null });
  }

  return {
    view: () => v,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    setOn,
    format: (action) => post({ type: "edit-format", action }),
    undo: () => void runUndo(false),
    redo: () => void runUndo(true),
    dismiss: () => set({ notice: null }),
    destroy() {
      window.removeEventListener("message", onMessage);
      listeners.clear();
      clearTimeout(savedTimer);
    },
  };
}
