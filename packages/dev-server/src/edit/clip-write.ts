// The editor's side of the system clipboard, in its own window (the dashboard, the dev
// shell): a copy is written with a copy event of that window (`execCommand("copy")`,
// which a key the person pressed in this window allows), with the editor's own type
// beside plain text; where that is not allowed, the plain text alone. A copy or cut
// pressed in the deck's page is written by the page itself, in its own event, with the
// clip the editor handed it (a key pressed there does not let this window write in every
// browser). A paste event is read into the strings the editor checks. Browser only;
// nothing here decides what is copied or pasted.

import { CLIP_LIMITS, CLIP_MIME, clipFormats, type Clip, type ClipStrings } from "./model";

const CATCHER = "data-lst-clip";
let catcher: HTMLTextAreaElement | null = null;
/** What had the focus before the catcher took it for a clipboard key. */
let back: Element | null = null;

/** An editable place off the page, focused only for the moment of a copy or a paste:
 *  WebKit fires the clipboard's events only with an editable focus and a selection, so
 *  Safari would copy and paste nothing from a button or a slide of the list. */
function catcherEl(): HTMLTextAreaElement {
  if (catcher && catcher.isConnected) return catcher;
  const t = document.createElement("textarea");
  t.setAttribute(CATCHER, "");
  t.setAttribute("aria-hidden", "true");
  t.tabIndex = -1;
  t.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;border:0;padding:0;margin:0;resize:none;overflow:hidden;z-index:-1;";
  document.body.appendChild(t);
  catcher = t;
  return t;
}

function holdFocus(text: string): HTMLTextAreaElement {
  const t = catcherEl();
  const active = document.activeElement;
  if (active !== t) back = active;
  t.value = text || " ";
  t.focus({ preventScroll: true });
  t.select();
  return t;
}

function giveBack(): void {
  const t = catcher;
  if (!t) return;
  t.value = "";
  if (document.activeElement !== t) return;
  const was = back;
  back = null;
  if (was instanceof HTMLElement && was !== document.body && was.isConnected) was.focus({ preventScroll: true });
  else t.blur();
}

/** Ctrl/Cmd+V pressed outside a text field of this window: the catcher has the focus for
 *  that moment, so the paste event comes in every browser (the focus goes back right
 *  after it). Call it from the key's keydown, before anything prevents its default. */
export function catchPaste(e: KeyboardEvent, mac: boolean): void {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey || e.shiftKey || e.isComposing || typeof e.key !== "string" || e.key.toLowerCase() !== "v") return;
  holdFocus(" ");
  setTimeout(giveBack, 0);
}

/** What a clipboard event was meant for: the element that had the focus before a
 *  clipboard key moved it to the catcher, else the event's own target. */
export function clipTarget(e: Event): HTMLElement | null {
  const t = e.target;
  if (t instanceof Element && t.hasAttribute(CATCHER)) return back instanceof HTMLElement ? back : null;
  return t instanceof HTMLElement ? t : null;
}

/** Put a copy on the clipboard: true once it is there with the editor's own type, false
 *  when only its plain text (or nothing) could be written. */
export async function writeClip(clip: Clip, plain?: string): Promise<boolean> {
  const f = clipFormats(clip);
  if (plain !== undefined) f.plain = plain;
  let done = false;
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    e.clipboardData.setData("text/plain", f.plain);
    e.clipboardData.setData(CLIP_MIME, f.json);
    e.preventDefault();
    e.stopImmediatePropagation();
    done = true;
  };
  try {
    document.addEventListener("copy", onCopy, true);
    // Something selected in an editable place, which WebKit's copy needs.
    holdFocus(f.plain);
    try {
      document.execCommand("copy");
    } finally {
      document.removeEventListener("copy", onCopy, true);
      giveBack();
    }
  } catch {
    // Not allowed here: the plain text below.
  }
  if (done) return true;
  try {
    await navigator.clipboard.writeText(f.plain);
  } catch {
    // Nothing could be written; the editor keeps its own copy for its menu's Paste.
  }
  return false;
}

/** What a paste event hands over, capped, for `readClip`. */
export function pasteStrings(data: DataTransfer | null | undefined): ClipStrings {
  const get = (type: string, max: number) => {
    try {
      const v = data?.getData(type) ?? "";
      return v && v.length <= max ? v : null;
    } catch {
      return null;
    }
  };
  return { json: get(CLIP_MIME, CLIP_LIMITS.json), html: get("text/html", CLIP_LIMITS.html), plain: get("text/plain", CLIP_LIMITS.plain) };
}
