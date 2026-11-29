// One key router for Edit mode: whatever window has the focus (the deck's page,
// the editor around it, the slide rail), a key means the same thing. The page keeps
// only what the browser needs for typing in the text being edited and reports every
// other key; the editor runs its own keys and the reported ones through routeKey.
// Pure and browser-safe. `keyName` and `pageKeeps` run in the deck's page as well
// (their source is inlined into it), so they use nothing from around them.

import { COMMANDS, whyNot, type Command, type CommandId, type EditState } from "./commands";
import { keyName, pageKeeps, type KeyLike } from "./key-name";

export { keyName, pageKeeps, type KeyLike } from "./key-name";

/** Changes the deck's page starts by itself (keys it reports, list keys sent with its
 *  text, a drag in a list): at most this many in this window, one budget for all. */
export const PAGE_BURST = 8;
export const PAGE_WINDOW_MS = 2000;

/** Where a key was pressed. */
export type KeyFrom = "page" | "editor" | "rail";

export interface KeyContext {
  /** The deck's page (a key it reported), the editor around it, or a slide in the rail. */
  from: KeyFrom;
  /** On the editor's side: the key went to a field of its own (an input, the code
   *  editor, an open menu or dialog), which handles it. */
  field?: boolean;
  /** On the editor's side: that field is an open menu of the toolbar (More, a colour,
   *  Insert) with no text field of its own. The menu keeps its keys, but undo and redo
   *  stay the editor's, so Ctrl/Cmd+Z works with a menu open. */
  menu?: boolean;
  /** From the page: the key went to the text being edited, and that text has
   *  typing not saved yet. */
  typing?: boolean;
  unsaved?: boolean;
  mac: boolean;
  state: EditState;
}

/** What a key is: a command (with why it is off, when it is: the key is still the
 *  editor's, so nothing else acts on it), typing the page keeps, the deck's own (only
 *  outside Edit mode), or nothing for the editor to do. */
export type KeyRoute = { command: CommandId; key: string; disabled?: string } | "typing" | "deck" | null;

/** Commands that also work outside Edit mode, from the editor's side. */
const OUTSIDE = new Set<CommandId>(["undo", "redo", "slide.new"]);
/** Commands of the slide a key on the rail also starts (besides the rail's own). */
const ON_RAIL = new Set<CommandId>(["undo", "redo", "escape", "shortcuts", "slide.new"]);

/** Commands whose keys also work with a toolbar menu open. */
const IN_MENU = new Set<CommandId>(["undo", "redo"]);
/** Keys a Mac keeps for itself before a page sees them (Cmd+M minimizes the window). */
const MAC_TAKEN = new Set(["Mod+M", "Mod+H", "Mod+Q"]);

/** A command's keys as a host shows them on this platform: without the ones the
 *  system keeps for itself, each label once (`Ctrl+M` and `Mod+M` read the same
 *  outside a Mac). The first is the one a menu or a tooltip names. */
export function shownKeys(keys: readonly string[], mac: boolean): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of keys) {
    if (mac && MAC_TAKEN.has(k)) continue;
    const label = keyLabel(k, mac);
    if (seen.has(label)) continue;
    seen.add(label);
    out.push(k);
  }
  return out;
}

let byKey: Map<string, Command[]> | null = null;
function commandsFor(name: string): Command[] {
  if (!byKey) {
    byKey = new Map();
    for (const c of COMMANDS)
      for (const k of c.keys) {
        const list = byKey.get(k) ?? [];
        list.push(c);
        byKey.set(k, list);
      }
  }
  return byKey.get(name) ?? [];
}

/** Every key name some command of the slide takes: the page holds these back from
 *  the browser (no bookmark dialog on Ctrl+B, no scrolling on an arrow). */
export function boundKeys(): string[] {
  // The rail's keys never come from the page, which keeps them as they are; a paste
  // key is left to the browser, whose paste event carries the clipboard.
  return [...new Set(COMMANDS.flatMap((c) => (c.rail || c.pasteKey ? [] : c.keys)))].sort();
}

/** The marks a key puts on the words selected in the page's text. */
const SNAPSHOT_MARKS = new Set<string>(["bold", "italic", "strike", "underline"]);

export function routeKey(e: KeyLike, ctx: KeyContext): KeyRoute {
  const s = ctx.state;
  if (!s.on && ctx.from === "page") return "deck";
  if (ctx.field && !ctx.menu) return null;
  if (s.on && ctx.from === "page" && pageKeeps(e, ctx.typing === true, ctx.unsaved === true, ctx.mac)) return "typing";
  const name = keyName(e, ctx.mac);
  if (!name) return null;
  for (const c of commandsFor(name)) {
    // A paste comes as the browser's paste event, with what the clipboard holds.
    if (c.pasteKey) continue;
    if (ctx.field && !IN_MENU.has(c.id)) continue;
    // The rail's own keys work there only, in Edit mode and outside it; the slide's
    // commands never from the rail.
    if (c.rail ? ctx.from !== "rail" : ctx.from === "rail" && !ON_RAIL.has(c.id)) continue;
    if (!s.on && !OUTSIDE.has(c.id) && !c.rail) continue;
    // A key from the deck's page (deck code's window) never reaches the rail's slide
    // actions or the assistant, whatever it carries.
    if (ctx.from === "page" && c.editorOnly) continue;
    const w = c.when(s);
    if (w === "hidden") continue;
    // A mark key pressed in a text that takes marks: the page's own selection decides
    // (it sends it with the text), since the editor's report of it can lag a key pressed
    // at once after a double click or a save. No words selected is said then.
    if (w !== "shown" && ctx.from === "page" && ctx.typing === true && s.text?.marks && SNAPSHOT_MARKS.has(c.id)) return { command: c.id, key: name };
    return w === "shown" ? { command: c.id, key: name } : { command: c.id, key: name, disabled: whyNot(w)! };
  }
  return null;
}

/** A key name as the shortcut sheet and tooltips show it on this platform:
 *  `⌘⇧Z` on a Mac, `Ctrl+Shift+Z` elsewhere. */
export function keyLabel(name: string, mac: boolean): string {
  const parts = name.split("+");
  const base = parts.pop() ?? "";
  const shown: Record<string, string> = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Escape: "Esc", PageUp: "Page Up", PageDown: "Page Down", Space: "Space" };
  const b = shown[base] ?? base;
  if (mac) {
    const sym: Record<string, string> = { Ctrl: "⌃", Mod: "⌘", Alt: "⌥", Shift: "⇧" };
    return parts.map((p) => sym[p] ?? p).join("") + b;
  }
  const words: Record<string, string> = { Mod: "Ctrl", Meta: "Win" };
  return [...parts.map((p) => words[p] ?? p), b].join("+");
}

/** This browser runs on a Mac (Cmd is the command key). */
export function isMac(nav: { platform?: string; userAgent?: string } | undefined = typeof navigator === "undefined" ? undefined : navigator): boolean {
  const p = nav?.platform || nav?.userAgent || "";
  return /Mac|iPhone|iPad|iPod/i.test(p);
}
