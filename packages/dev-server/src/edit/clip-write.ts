// The editor's side of the system clipboard, in its own window (the dashboard, the dev
// shell): a copy is written with a copy event of that window (`execCommand("copy")`,
// which a key the person pressed, also in the deck's page, allows), with the editor's
// own type beside plain text; where that is not allowed, the plain text alone. A paste
// event is read into the strings the editor checks. Browser only; nothing here decides
// what is copied or pasted.

import { CLIP_LIMITS, CLIP_MIME, clipFormats, type Clip, type ClipStrings } from "./model";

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
    try {
      document.execCommand("copy");
    } finally {
      document.removeEventListener("copy", onCopy, true);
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
