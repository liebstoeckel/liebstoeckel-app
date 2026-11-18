// The two key functions the deck's page and the editor's key router share: a key in
// one normal form, and whether the text being edited keeps a key. Both run in the
// deck's page as they are (their source is inlined into it), so they use nothing
// from around them; this module imports nothing, so the dev drawer that runs the
// page's edit code stays small.

/** The parts of a keyboard event the router reads. */
export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
}

/** A key in one normal form: `Mod+Shift+Z`, `ArrowLeft`, `Shift+ArrowLeft`, `?`,
 *  `Space`. `Mod` is Cmd on a Mac and Ctrl elsewhere; the other one is named
 *  (`Ctrl+` on a Mac, `Meta+` elsewhere). A letter is upper case with Shift named;
 *  any other character already carries Shift (`?`, not `Shift+/`), except Mod+Shift with
 *  the comma or full-stop key (`Mod+Shift+,`, `Mod+Shift+.`). Self-contained:
 *  the deck's page runs it too. */
export function keyName(e: KeyLike, mac: boolean): string {
  const k = typeof e.key === "string" ? e.key : "";
  if (!k) return "";
  const mod = mac ? !!e.metaKey : !!e.ctrlKey;
  const other = mac ? !!e.ctrlKey : !!e.metaKey;
  let shift = !!e.shiftKey;
  let base = k;
  const code = typeof e.code === "string" ? e.code : "";
  if (k === " ") base = "Space";
  else if (e.altKey && /^Key[A-Z]$/.test(code)) base = code.slice(3);
  else if (e.altKey && /^Digit[0-9]$/.test(code)) base = code.slice(5);
  // Mod+Shift with the comma or full-stop key names that key, whatever character
  // Shift makes of it on this keyboard (`<` and `>` in the US, `;` and `:` in Germany).
  else if (mod && shift && (code === "Comma" || code === "Period")) base = code === "Comma" ? "," : ".";
  else if (Array.from(k).length === 1) {
    if (/^[a-z]$/i.test(k)) base = k.toUpperCase();
    else shift = false;
  }
  return (other ? (mac ? "Ctrl+" : "Meta+") : "") + (mod ? "Mod+" : "") + (e.altKey ? "Alt+" : "") + (shift ? "Shift+" : "") + base;
}

/** Whether the deck's page keeps a key for the text being edited (`typing`: the key
 *  went to it) instead of reporting it: characters and the input method's keys,
 *  moving the caret and selecting (with any modifier), Backspace and Delete, Enter
 *  and Esc (they end the edit there, its text saved first), Tab (held there, so the
 *  focus stays in the text), the clipboard and select-all. Undo and redo are the
 *  editor's also while typing is not saved yet: it saves the typing first and takes
 *  back the whole typing session in that text at once (`_unsaved` is the page's
 *  report of that, kept for the editor's key router). Self-contained: the page runs it. */
export function pageKeeps(e: KeyLike, typing: boolean, _unsaved: boolean, mac: boolean): boolean {
  if (!typing) return false;
  const k = typeof e.key === "string" ? e.key : "";
  if (e.isComposing || k === "Process" || k === "Dead" || k === "Unidentified" || k === "Compose" || k === "") return true;
  // A Mac's Ctrl+letter moves the caret in a text (Ctrl+A, Ctrl+E, Ctrl+K).
  if (mac && e.ctrlKey && !e.metaKey) return true;
  const mod = mac ? !!e.metaKey : !!e.ctrlKey;
  // AltGr (Ctrl+Alt on Windows and Linux) types characters.
  const altGr = !mac && !!e.ctrlKey && !!e.altKey && !e.metaKey;
  const keys = ["Backspace", "Delete", "Enter", "Escape", "Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];
  if (keys.indexOf(k) >= 0) return true;
  if (Array.from(k).length !== 1) return false;
  if (!mod || altGr) return true;
  const c = k.toLowerCase();
  if (!e.altKey && (c === "a" || c === "c" || c === "x" || c === "v")) return true;
  return false;
}

