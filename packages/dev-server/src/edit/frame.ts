// The edit code that runs in a deck's page, beside deck code. In Edit mode a click
// selects a part of the slide (its frame and handles); a click on the selected part's
// text, a double click (the word selected), Enter or a typed letter makes that text
// editable in place, and what the person types goes to the editor around the page
// (the dashboard hosted, the dev shell locally) as a request to change the source.
// The editor checks every request against the file and answers; this side only keeps
// the person's text safe until it is saved:
//
// - commits after a short pause in typing (300 ms), on Enter, Esc and when the
//   page loses focus;
// - keeps what was typed when the slide re-renders under it (an outside change
//   rewrote the text node, or replaced it: it is found again by its stamp or its
//   text), and says so when it cannot;
// - after a refusal keeps the text and waits for the next keystroke (or, when the
//   slide was only behind, for the slide to catch up: the typing then goes on top of
//   the change, a list key refused with it is pressed again where the caret followed,
//   and the person is told if it does not catch up in a moment);
// - decides the slide's text against the person's in one reconcile (reconcile.ts) on
//   every path that can meet a change from elsewhere, so a redraw that came while a
//   decision had to wait (a list key or a save on its way, an input method composing)
//   is decided once it can be, the caret following the other editor's words;
// - tells the editor whether the text is saved, so it never says so while the page
//   holds other text;
// - keeps editing after a mark, colour or size, with the same words selected once
//   the slide is rebuilt with it (the text is read again from its element, the
//   selection put back by its characters). A mark is the editor's: asked for it, the
//   page sends its text and where its selection is, and the editor decides the rest.
//
// The page names what the person did in five messages (edit-hit: what a click picked,
// with the modifier keys; edit-key; edit-text: a caret, a save, an end, a miss;
// edit-drag; edit-file) and two that only help the editor draw (edit-ready, edit-box);
// the editor answers with edit-mode, edit-select, edit-result, edit-preview and
// edit-stop.
//
// While Edit mode is on, deck code gets no clicks or keys (they are stopped before
// it sees them, links do not navigate), so typing never turns a slide. The page keeps
// the keys the text being edited needs and reports every other key to the editor,
// whose key router decides what it is (keys.ts), the same way as for its own keys.
//
// Self-contained: serialized with toString() into hosted pages, and called as it is
// by the dev drawer. No imports, nothing from the module around it: the functions it
// shares with the editor (the key router's two, the click rule, the word and the
// snapping) come in as arguments.

import { keyName, pageKeeps } from "./key-name";
import { followChange, pressIntent, wordAt } from "./selection";
import { entryAfterSave, entryFromStamp, openedRange, rebaseText, reconcileText, REFUSED_KEY, refusedKeyAction, typedOver, type ReconcileMode, type RefusedKey, type TextView } from "./reconcile";
import { freeSpot, placeOnCanvas, snapBox, snapEdges } from "./arrange";
import type { ListKey, ListText } from "./model/keys";
import { LOCK_WORDS, SURVEY_MAX } from "./lock-words";

export interface EditFrameNames {
  /** `source` of messages from the page to its parent. */
  preview: string;
  /** `source` of messages from the parent to the page. */
  editor: string;
}

/** The editor's functions the page runs as they are: a key in one normal form,
 *  whether the text being edited keeps a key, what a click does (object first), the
 *  word a double click selects, and where a dragged part snaps. */
export interface EditFrameKeys {
  name: typeof keyName;
  keeps: typeof pageKeeps;
  press: typeof pressIntent;
  word: typeof wordAt;
  snap: typeof snapBox;
  edges: typeof snapEdges;
  spot: typeof freeSpot;
  inside: typeof placeOnCanvas;
  follow: typeof followChange;
  reconcile: typeof reconcileText;
  rebase: typeof rebaseText;
  typed: typeof typedOver;
  stampEntry: typeof entryFromStamp;
  savedEntry: typeof entryAfterSave;
  refusedKey: typeof refusedKeyAction;
  opened: typeof openedRange;
  policy: RefusedKey;
  /** Why a part is locked, by the editor's key: the words the page shows for it. */
  locks: Readonly<Record<string, string>>;
  /** The most parts one survey of the slide names. */
  surveyMax: number;
}

export function editFrame(cfg: EditFrameNames, keys: EditFrameKeys): void {
  if (window.parent === window) return;
  const W = window as unknown as Record<string, unknown>;
  if (W.__lstEditFrame) return;
  W.__lstEditFrame = true;

  type Entry = { file: string; from: number; to: number; exact: boolean };
  interface Tracked {
    node: Text;
    /** The element whose stamp lists this node, and the node's place in its list. */
    owner: Element;
    index: number;
    entry: Entry | null;
    /** The text the source has for it (as last saved or shown). */
    original: string;
    /** What the page shows: the person's text. */
    latest: string;
    /** Another editor's text for it, shown by the slide while the person had unsaved
     *  typing here: nothing is saved over it until the person chooses. */
    theirs?: string;
    /** For text matched by value: which of the equal texts on the slide. */
    nth?: number;
    of?: number;
    /** The slide's text had no-break spaces of its own: keep the ones in it. */
    nbsp?: boolean;
    /** What the node showed when the page last looked, where it is not the person's text
     *  (the slide drew while a list key was on its way): the caret's offsets are in it. */
    dom?: string;
    /** A text the slide drew here that is not decided yet (it came while a save was on
     *  its way, or a list key, or an input method composed). */
    slide?: string | null;
    /** The slide's last drawn text for the node: what a fresh stamp of it describes. */
    drawn?: string;
    /** The stamp of the save on its way, drawn before its answer came: the entry once it does. */
    next?: Entry | null;
  }
  interface Session {
    id: number;
    /** An MDX text by its stamps, text the code states by value, or a layout's text
     *  prop (its whole text, across its marks). */
    kind: "stamp" | "literal" | "rich";
    /** For a layout's text: which of the equal texts on the slide. */
    nth?: number;
    of?: number;
    root: HTMLElement;
    tracked: Tracked[];
    marks: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    inflight: { seq: number; sent: Map<Tracked, string>; entries: Map<Tracked, Entry | null>; endAfter: boolean; list?: string; snap?: boolean; span: Span } | null;
    /** What the person replaced since the text the next save starts from (a layout
     *  text's, from the browser's own input ranges). */
    span: Span;
    /** A mark was saved and the slide has not shown it yet: the next one waits for it. */
    rebuild: ReturnType<typeof setTimeout> | null;
    /** A refusal or an outside change: wait for the person (or the slide) first. */
    blocked: "refused" | "stale" | "changed" | "broken" | null;
    /** A save refused as behind its file: what the text says there now (when the editor
     *  said), the moment the page stops waiting quietly for the slide to show it, and
     *  whether it was saved again on the caught-up text once already. */
    stale?: { text: string | null; timer: ReturnType<typeof setTimeout> | null; told: boolean; again: boolean };
    /** A list key refused because the slide was behind its file (its kept key's code):
     *  pressed again (or not) once the page caught up. */
    key?: string | null;
    /** The caret was inside words another editor replaced while that key waited. */
    keyInside?: boolean;
    /** Whether the text is saved, as last said to the editor. */
    told?: "saved" | "saving" | "held";
    /** Run once the pending text is saved, or the slide showed the last mark (the
     *  editor asked for the text and its selection meanwhile, `queuedKeep`). */
    queued: (() => void) | null;
    queuedKeep: number | null;
    endAfter: boolean;
    /** The root held exactly one text node: it is that text, whatever the browser does. */
    single: boolean;
    /** Text in the root that is not the source's (inline code): typing there is refused. */
    others: Map<Text, string>;
    /** The root's text as shown, and its place among the slide's elements of that
     *  kind showing the same: how it is found again if the slide replaces it. */
    shown: string;
    peer: number;
    /** The slide it is on: found again only there. */
    slide: number;
    /** The editor said it is a bullet's text, its second line, or an MDX item of a list
     *  inside another: it takes the list keys. */
    list?: ListText;
    /** The layout part it is in (`bullets.2`): names it to the editor when it is empty. */
    part?: string;
    /** Typing the page could not follow: the element tree as it was before, so Esc can
     *  put the text back as saved. */
    revert?: Map<Node, Node[]>;
  }
  /** A place in the text being edited, in characters as shown (anchor and focus). */
  type Chars = { a: number; f: number };
  /** The stretch of a text the person replaced since a base text, as how much of the
   *  base's start (`p`) and end (`s`) is still as it was: null, nothing replaced;
   *  "unknown", a change the page did not see the range of. */
  type Span = { p: number; s: number } | "unknown" | null;
  /** Two spans one after the other (the second on the text the first left). */
  const joinSpan = (a: Span, b: Span): Span => (a === null ? b : b === null ? a : a === "unknown" || b === "unknown" ? "unknown" : { p: Math.min(a.p, b.p), s: Math.min(a.s, b.s) });

  const post = (m: Record<string, unknown>) => {
    try {
      parent.postMessage({ source: cfg.preview, ...m }, "*");
    } catch {
      // nothing to tell
    }
  };
  const deckRoot = () => document.querySelector("[data-deck-root]") as HTMLElement | null;
  const slideIndex = () => Number(deckRoot()?.getAttribute("data-slide") ?? -1);
  const vw = () => innerWidth;
  const vh = () => innerHeight;
  const rectOf = (r: DOMRect) => ({ x: r.left, y: r.top, w: r.width, h: r.height });
  /** An element's box on the screen. A picture enlarged in its frame (a crop's zoom) is
   *  scaled around its focus and clipped back to its own box: its box is that frame,
   *  without its own scale, so the selection, the handles and a resize go by the frame. */
  const boxOf = (el: Element): DOMRect => {
    const r = el.getBoundingClientRect();
    if (el.tagName !== "IMG") return r;
    const cs = getComputedStyle(el);
    if (!cs.transform || cs.transform === "none") return r;
    let m: DOMMatrixReadOnly;
    try {
      m = new DOMMatrixReadOnly(cs.transform);
    } catch {
      return r;
    }
    const z = m.a;
    // A uniform scale only (what a zoom writes).
    if (!(z > 0) || Math.abs(m.d - z) > 1e-6 || m.b !== 0 || m.c !== 0) return r;
    const ow = (el as HTMLElement).offsetWidth;
    const oh = (el as HTMLElement).offsetHeight;
    if (!ow || !oh) return r;
    // The scale of what is around it (the stage fitting the canvas to the window).
    const k = r.width / (ow * z);
    const [ox, oy] = cs.transformOrigin.split(" ").map((v) => parseFloat(v) || 0);
    return new DOMRect(r.left - (ox ?? 0) * k * (1 - z) - m.e * k, r.top - (oy ?? 0) * k * (1 - z) - m.f * k, ow * k, oh * k);
  };

  let on = false;
  /** The key names the editor binds (it names them with Edit mode), and whether the
   *  command key is Cmd here. */
  let bound = new Set<string>();
  const mac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
  /** The modifier keys held with the person's last press, sent with what it picked. */
  let mods = { shift: false, alt: false, mod: false };
  for (const type of ["pointerdown", "contextmenu"]) {
    window.addEventListener(
      type,
      (e) => {
        const m = e as MouseEvent;
        if (m.isTrusted) mods = { shift: m.shiftKey, alt: m.altKey, mod: mac ? m.metaKey : m.ctrlKey };
      },
      true,
    );
  }
  /** What the editor handed the page to write on a copy or cut (`edit-clip`): its clip
   *  for the part it selected, and for the words selected in the text being typed. The
   *  page writes one only while it still has that part or those words selected. */
  type Held = { id: number; slide: number; json: string; plain: string };
  let heldPart: (Held & { part: string }) | null = null;
  /** The editor's clip for several parts it selected, by their names. */
  let heldItems: (Held & { items: string[] }) | null = null;
  /** The clip the editor handed for what is selected now (one part, or the group). */
  const heldNow = (): Held | null => {
    if (heldPart && part && !group && heldPart.part === part.name && heldPart.slide === slideIndex()) return heldPart;
    const g = group;
    if (heldItems && g && !part && heldItems.slide === slideIndex() && heldItems.items.length === g.names.length && heldItems.items.every((n, i) => n === g.names[i])) return heldItems;
    return null;
  };
  let heldWords: (Held & { session: number; a: number; b: number }) | null = null;
  /** The words the page last asked the editor for a clip of. */
  let askedWords: { session: number; a: number; b: number; base: string } | null = null;
  /** A copy or cut key let through for the editor's clip of the selected part, until its
   *  clipboard event comes (or, if none does, the key goes to the editor after all). */
  let clipKey: { cut: boolean; key: KeyboardEvent; unsaved: boolean } | null = null;
  /** The editor offers block actions (it said so with Edit mode): select blocks then. */
  let blocksOn = false;
  let seq = 0;
  let session: Session | null = null;
  /** A text the editor was asked about: where its caret or selection goes, and what
   *  the person typed meanwhile (a letter that started the edit, and those after it). */
  let pendingBegin: { seq: number; owner: HTMLElement; tracked: Tracked[]; kind: "stamp" | "literal" | "rich"; nth?: number; of?: number; caret: { node: Text; offset: number }; range: Chars; typed: string; shown?: string } | null = null;
  /** A list key went with the text (Enter, Backspace at its start, Tab): what the person
   *  types until the text the editor selects next opens is kept here and typed there
   *  (`\n` another Enter, `\b` a Backspace at its start). */
  let listWait: { typed: string; until: number; leave?: boolean } | null = null;
  /** Shift+Enter was said to take no line break in this page already. */
  let toldBreak = false;
  /** A key held back for the editor (Ctrl/Cmd with a key it binds, a mark most of the
   *  time) or the text sent for its mark: what the person types until the mark is on
   *  the slide is kept here and typed then, so no letter goes missing in the slide's
   *  rebuild. Typed as it is if nothing comes of it. */
  let markWait: { typed: string; timer: ReturnType<typeof setTimeout> } | null = null;
  /** Text nodes the page put into an empty layout text to type in: the slide has none
   *  there. Once the slide draws its own, the typing moves onto it and these go. */
  const ours = new WeakSet<Text>();
  /** The page's own nodes of texts no longer typed in: they go once the slide draws its
   *  own text there (or drops them). */
  const leftOver = new Set<Text>();
  const sweep = () => {
    for (const n of leftOver) {
      const p = n.parentNode;
      if (!p || !n.isConnected) leftOver.delete(n);
      else if (Array.from(p.childNodes).some((c) => c !== n && c.nodeType === 3 && (c as Text).data !== "")) {
        n.remove();
        leftOver.delete(n);
      }
    }
  };
  /** A click the editor found ahead of the slide (its stamps, or a layout text's words,
   *  were behind the file): asked again once the slide caught up, for a moment. */
  /** An ask the editor refused because its file had changed (another editor): asked again
   *  once the slide draws that change, with the place in the text it was taken in. */
  let staleClick: { caret: { node: Text; offset: number }; range: Chars; shown: string; typed: string; until: number; owner: HTMLElement; rich: boolean } | null = null;
  /** What the editor asked to have selected (after an Undo), held until the slide
   *  shows it: a part, and maybe a stretch of its text. */
  let want: { slide: number; pick: { kind: "part"; part: string } | { kind: "block" | "item"; file: string; from: number; to: number } | { kind: "sized"; width: number; height: number; nth: number; of: number }; text: Chars | null; expect: string | null; until: number; was?: string | null } | null = null;
  let lastSel: { node: Text; start: number; end: number } | null = null;
  /** In a layout's text: the selection as offsets into the whole of it (it may span
   *  marks), and the text node the caret is in. */
  let lastRich: { a: number; b: number; node: Text } | null = null;
  /** Where the caret (or a selection) is in the text being edited, as of the last
   *  input or selection change. A re-render that writes a text node (the saved text
   *  coming back) moves the browser's caret to the node's start, and one that
   *  replaces the node drops it: this is where it goes back to. `focused`: the text
   *  had the focus, so the person is typing there. */
  let caretMemo: { anchor: { t: Tracked; offset: number }; focus: { t: Tracked; offset: number }; focused: boolean; chars: Chars | null } | null = null;
  /** The slide moved the caret while the page did not have the focus (the person was
   *  in the editor around it or another window): put back once the page has it again. */
  let restoreLater = false;
  let hovered: Element | null = null;
  /** The block the person selected (the one around the text they edit, or a part
   *  without text they clicked), and a block to select once the slide shows it. */
  let block: { el: Element; target: { kind: "block" | "item"; file: string; from: number; to: number } } | null = null;
  /** `same`: the block may be the one selected now (a drag changed its own range). */
  let wantBlock: { file: string; from: number; to: number; kind: "block" | "item"; until: number; same?: boolean } | null = null;

  // ---- stamps ----

  const parseStamp = (attr: string | null): { file: string; entries: Array<Entry | null> } | null => {
    if (!attr) return null;
    const bar = attr.lastIndexOf("|");
    if (bar <= 0) return null;
    const file = attr.slice(0, bar);
    const entries = attr
      .slice(bar + 1)
      .split(";")
      .map((e): Entry | null => {
        if (e === "-") return null;
        const [from, to, exact] = e.split(",").map(Number);
        return Number.isInteger(from) && Number.isInteger(to) ? { file, from: from!, to: to!, exact: exact === 1 } : null;
      });
    return { file, entries };
  };
  const textChildren = (el: Element) => Array.from(el.childNodes).filter((n): n is Text => n.nodeType === 3);
  /** A text node's stamp entry: its owner and place in the owner's list. */
  const stampOf = (node: Text): { owner: Element; index: number; entry: Entry } | null => {
    const owner = node.parentElement;
    if (!owner) return null;
    const stamp = parseStamp(owner.getAttribute("data-lst-t"));
    if (!stamp) return null;
    const index = textChildren(owner).indexOf(node);
    const entry = index >= 0 ? stamp.entries[index] : null;
    return entry ? { owner, index, entry } : null;
  };
  const inCode = (el: Element) => !!el.closest("svg, pre, code, textarea, input, select, script, style");

  // ---- the looks: what can be clicked, what is being edited ----

  const style = document.createElement("style");
  style.textContent =
    // A part a click selects shows it can be moved; the selected part's text, that it is typed in.
    "[data-lst-edit-hover]{outline:2px dashed rgba(200,169,106,.85)!important;outline-offset:3px!important;cursor:move!important}" +
    "[data-lst-edit-hover=text]{cursor:text!important}" +
    "[data-lst-editing]{outline:2px solid #c8a96a!important;outline-offset:3px!important;box-shadow:0 0 0 5px rgba(0,0,0,.35)!important;cursor:text!important;caret-color:currentColor}" +
    "[data-lst-edit-on] [data-deck-root]{cursor:default}" +
    "[data-lst-block]{outline:1px solid rgba(200,169,106,.55)!important;outline-offset:7px!important}" +
    "svg[data-lst-edit-hover],img[data-lst-edit-hover]{cursor:pointer!important}" +
    // A part the editor said cannot be changed by hand: grey, with the lock beside it.
    "[data-lst-edit-on] [data-lst-edit-hover=locked]{outline-color:rgba(150,150,150,.95)!important;cursor:default!important}" +
    // A part hidden by hand shows in Edit mode only, dimmed, so it can be selected and shown again.
    "[data-lst-edit-on] [data-lst-hidden]{opacity:.35!important;outline:1.5px dashed rgba(200,169,106,.9)!important;outline-offset:4px!important}" +
    // A part kept in its space without the text box it became (its item went): the same.
    "[data-lst-edit-on] [data-lst-kept-shown]{visibility:visible!important;opacity:.35!important;outline:1.5px dashed rgba(200,169,106,.9)!important;outline-offset:4px!important}" +
    // A text that still holds its layout's words ("Title", "First point"): dimmed, with a dashed underline.
    "[data-lst-edit-on] [data-lst-placeholder]{opacity:.5!important;text-decoration:underline dashed rgba(200,169,106,.95)!important;text-decoration-thickness:2px!important;text-underline-offset:.2em!important}" +
    // An empty layout text (a new bullet) keeps a line's height in Edit mode, so it shows and takes a click.
    "[data-lst-edit-on] [data-lst-rich]:empty{min-height:1lh;min-width:2ch}" +
    "[data-lst-edit-on] [data-lst-rich]:empty:not([data-lst-editing]){outline:1px dashed rgba(200,169,106,.6);outline-offset:2px}" +
    // A new item waits for a click (or a drag) that says where it goes.
    "[data-lst-placing],[data-lst-placing] *{cursor:crosshair!important}";
  const mountStyle = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  /** Parts hidden by hand: shown in Edit mode (the layout marks them for an editor),
   *  hidden again outside it. React leaves an attribute it set alone until its prop
   *  changes, and unhiding drops the marker, so the look follows the file. */
  const revealHidden = (show: boolean) => {
    const root = deckRoot();
    if (!root) return;
    // A layout may hide what holds a hidden part too (a picture's column): `data-lst-hides`
    // names the part, and it is shown and hidden with it, without the dimming.
    for (const el of Array.from(root.querySelectorAll(show ? "[data-lst-hidden],[data-lst-hides]" : "[data-lst-hidden]:not([hidden]),[data-lst-hides]:not([hidden])"))) {
      // A part placed freely stays out of the layout in Edit mode too: its text box
      // shows instead, and the space it took stays closed.
      const free = show && placedFreely(el);
      if (show && !free) {
        if (el.hasAttribute("hidden")) el.removeAttribute("hidden");
      } else if (!el.hasAttribute("hidden")) el.setAttribute("hidden", "");
    }
    // A part kept in its space (laid out, not drawn): shown dimmed in Edit mode unless it
    // was placed freely, whose text box shows instead over the space it kept.
    for (const el of Array.from(root.querySelectorAll("[data-lst-kept],[data-lst-kept-shown]"))) {
      const want = show && el.hasAttribute("data-lst-kept") && !placedFreely(el);
      if (want && !el.hasAttribute("data-lst-kept-shown")) el.setAttribute("data-lst-kept-shown", "");
      else if (!want && el.hasAttribute("data-lst-kept-shown")) el.removeAttribute("data-lst-kept-shown");
    }
  };
  /** The texts of a slide that still hold their layout's words, as the editor named them. */
  const placeholders = new Map<number, Array<{ part: string; text: string }>>();
  const squash = (t: string) => t.replace(/[\s\u00a0]+/g, " ").trim();
  /** A part's own words: its text without the parts inside it (a bullet's second line). */
  const ownText = (el: Element): string => {
    let out = "";
    const walk = (n: Node) => {
      for (const c of Array.from(n.childNodes)) {
        if (c.nodeType === 3) out += (c as Text).data;
        else if (c.nodeType === 1 && !(c as Element).hasAttribute("data-lst-part")) walk(c);
      }
    };
    walk(el);
    return squash(out);
  };
  /** Mark the parts that still say their layout's words, in Edit mode only, and only
   *  while they say exactly that (typing over them takes the mark off at once). The
   *  text being typed in keeps its own look. */
  const markPlaceholders = () => {
    const want = new Set<Element>();
    const list = on ? placeholders.get(slideIndex()) : undefined;
    if (list) {
      for (const p of list) {
        const el = partNamed(p.part);
        if (!el || el.closest("[data-lst-editing]") || el.querySelector("[data-lst-editing]")) continue;
        if (ownText(el) === squash(p.text)) want.add(el);
      }
    }
    for (const el of Array.from(document.querySelectorAll("[data-lst-placeholder]"))) if (!want.has(el)) el.removeAttribute("data-lst-placeholder");
    for (const el of want) if (!el.hasAttribute("data-lst-placeholder")) el.setAttribute("data-lst-placeholder", "");
  };
  /** A hidden part whose slide has a free layer item of its name: the part placed freely. */
  const placedFreely = (el: Element): boolean => {
    const name = el.getAttribute("data-lst-part") ?? el.getAttribute("data-lst-hides");
    if (!name || !/^[a-z]+$/.test(name)) return false;
    // The layer is a sibling of the layout's root (or of the box around it): look in
    // the nearest box that holds one, in both of its groups (behind and in front).
    for (let n = el.parentElement; n; n = n.parentElement) {
      const layers = n.querySelectorAll(":scope > [data-lst-layer]");
      if (layers.length) return Array.from(layers).some((layer) => !!layer.querySelector(`[data-lst-part="layer.${name}"]`));
      if (n.hasAttribute("data-deck-root")) return false;
    }
    return false;
  };
  /** The parts of the slide the editor said cannot be changed by hand (its answer to
   *  the page's last survey), and why, as the editor's key. */
  let locked = new Map<Element, string>();
  // The lock and its reason, for the hovered locked part: a layer of the page's own over
  // the slide, outside the deck's root and never taking a pointer, with the lock outside
  // the part's top-right corner (beyond its outline) so it never covers what is in it.
  const lockLayer = document.createElement("div");
  lockLayer.setAttribute("data-lst-locks", "");
  lockLayer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;contain:strict";
  const lockIcon = document.createElement("div");
  lockIcon.setAttribute("data-lst-lock", "");
  lockIcon.style.cssText = "position:absolute;width:20px;height:20px;border-radius:50%;background:#6e6e6e;box-shadow:0 1px 3px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center";
  {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    for (const [k, v] of [["width", "12"], ["height", "12"], ["viewBox", "0 0 24 24"], ["fill", "none"], ["stroke", "#fff"], ["stroke-width", "2.5"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["aria-hidden", "true"]]) svg.setAttribute(k!, v!);
    const body = document.createElementNS(NS, "rect");
    for (const [k, v] of [["x", "5"], ["y", "11"], ["width", "14"], ["height", "10"], ["rx", "2"]]) body.setAttribute(k!, v!);
    const shackle = document.createElementNS(NS, "path");
    shackle.setAttribute("d", "M8 11V7a4 4 0 0 1 8 0v4");
    svg.append(body, shackle);
    lockIcon.appendChild(svg);
  }
  const lockWhy = document.createElement("div");
  lockWhy.setAttribute("data-lst-lock-why", "");
  lockWhy.setAttribute("role", "tooltip");
  lockWhy.style.cssText = "position:absolute;max-width:300px;padding:5px 9px;border-radius:6px;background:rgba(28,28,28,.95);color:#f2f2f2;font:500 12px/1.35 system-ui,-apple-system,'Segoe UI',sans-serif;letter-spacing:0;text-align:left;box-shadow:0 2px 8px rgba(0,0,0,.35);white-space:normal";
  lockLayer.append(lockIcon, lockWhy);
  /** Show the lock and its reason beside a locked part (null: none). */
  const showLock = (el: Element | null, why: string | null) => {
    const words = why && Object.prototype.hasOwnProperty.call(keys.locks, why) ? keys.locks[why] : null;
    if (!el || !words || !on || !el.isConnected) {
      if (lockLayer.isConnected) lockLayer.remove();
      return;
    }
    if (!lockLayer.isConnected) document.documentElement.appendChild(lockLayer);
    lockWhy.textContent = words;
    const r = boxOf(el);
    const size = 20;
    // The outline is 2px wide, 3px off the part: the lock starts beyond it.
    const gap = 7;
    const x = Math.min(Math.max(2, r.right + gap - size / 2), vw() - size - 2);
    let y = r.top - gap - size;
    // At the top edge of the window: below the part's corner instead, still outside it.
    const below = y < 2;
    if (below) y = Math.min(r.bottom + gap, vh() - size - 2);
    lockIcon.style.left = `${x}px`;
    lockIcon.style.top = `${y}px`;
    // The reason on the lock's left, on its line, inside the window.
    const tw = lockWhy.offsetWidth;
    const th = lockWhy.offsetHeight;
    lockWhy.style.left = `${Math.max(2, x - 6 - tw)}px`;
    lockWhy.style.top = `${Math.max(2, Math.min(below ? y : y + size - th, vh() - th - 2))}px`;
  };
  let hoveredText = false;
  const setHover = (el: Element | null, text = false) => {
    const why = el && on ? (locked.get(el) ?? null) : null;
    const look = why ? "locked" : text ? "text" : "";
    if (hovered === el && (!el || el.getAttribute("data-lst-edit-hover") === look)) return;
    hovered?.removeAttribute("data-lst-edit-hover");
    hovered = el;
    hoveredText = text;
    hovered?.setAttribute("data-lst-edit-hover", look);
    showLock(el, why);
  };
  /** The hovered part again, with what the editor says of it now. */
  const refreshHover = () => {
    const el = hovered;
    if (!el) return showLock(null, null);
    hovered = null;
    el.removeAttribute("data-lst-edit-hover");
    setHover(el.isConnected ? el : null, hoveredText);
  };

  // ---- finding the text under a point ----

  const textAt = (x: number, y: number): { node: Text; offset: number } | null => {
    const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null; caretRangeFromPoint?: (x: number, y: number) => Range | null };
    let node: Node | null = null;
    let offset = 0;
    if (typeof d.caretPositionFromPoint === "function") {
      const p = d.caretPositionFromPoint(x, y);
      if (p) {
        node = p.offsetNode;
        offset = p.offset;
      }
    } else if (typeof d.caretRangeFromPoint === "function") {
      const r = d.caretRangeFromPoint(x, y);
      if (r) {
        node = r.startContainer;
        offset = r.startOffset;
      }
    }
    // A text of no-break spaces counts (an empty list item to type into).
    if (!node || node.nodeType !== 3 || !/[^ \t\n\r]/.test((node as Text).data)) return null;
    // The caret can land on a text next to the point: the text must hold the point.
    const range = document.createRange();
    range.selectNodeContents(node);
    const hit = Array.from(range.getClientRects()).some((r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2);
    return hit ? { node: node as Text, offset } : null;
  };
  /** The text at a point, or, for a point in a text's own element but beside its
   *  words (the empty end of a heading's line), the end of that element's text. */
  const textNear = (x: number, y: number): { node: Text; offset: number } | null => {
    const hit = textAt(x, y);
    if (hit) return hit;
    const root = deckRoot();
    const el = document.elementFromPoint(x, y);
    if (!root || !el || el === root || !root.contains(el) || inCode(el)) return null;
    const owner = el.closest("[data-lst-t]");
    const host = owner && root.contains(owner) ? owner : el.childNodes.length === 1 && el.firstChild?.nodeType === 3 ? el : null;
    if (!host) return null;
    const texts = textChildren(host).filter((t) => /[^ \t\n\r]/.test(t.data));
    const last = texts[texts.length - 1];
    return last ? { node: last, offset: last.data.replace(/\s+$/, "").length } : null;
  };

  /** Leaf elements under the slide showing exactly `text`, in page order. */
  const equalLeaves = (text: string): Text[] => {
    const root = deckRoot();
    if (!root) return [];
    const out: Text[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n && out.length < 200; n = walker.nextNode() as Text | null) {
      const p = n.parentElement;
      if (n.data === text && p && p.childNodes.length === 1 && !inCode(p) && p instanceof HTMLElement) out.push(n);
    }
    return out;
  };
  /** What a click on this text would edit: its stamped owner, or the leaf element
   *  for text matched by value; null when it is not text the source states. */
  /** The element holding a layout's text prop around a node (the layout marks it). */
  const richRootOf = (node: Node): HTMLElement | null => {
    const root = deckRoot();
    const el = (node.nodeType === 3 ? node.parentElement : (node as Element))?.closest("[data-lst-rich]");
    return el instanceof HTMLElement && root && root.contains(el) && !inCode(el) ? el : null;
  };
  const textsIn = (el: Element): Text[] => {
    const out: Text[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n && out.length < 200; n = walker.nextNode() as Text | null) out.push(n);
    return out;
  };
  /** Layout texts on the slide that show exactly `text`, in page order. */
  const equalRich = (text: string): HTMLElement[] => {
    const root = deckRoot();
    if (!root) return [];
    return (Array.from(root.querySelectorAll("[data-lst-rich]")) as HTMLElement[]).filter((e) => (e.textContent ?? "") === text).slice(0, 200);
  };
  /** Every text of the source in a stamped element and the stamped elements in it. */
  const stampTracked = (owner: Element): Tracked[] => {
    const tracked: Tracked[] = [];
    for (const el of [owner, ...Array.from(owner.querySelectorAll("[data-lst-t]"))]) {
      const stamp = parseStamp(el.getAttribute("data-lst-t"));
      if (!stamp) continue;
      textChildren(el).forEach((t, index) => {
        const entry = stamp.entries[index] ?? null;
        // Verbatim source text: a no-break space in the page is the browser's.
        if (entry) tracked.push({ node: t, owner: el, index, entry, original: entry.exact ? t.data.replace(/\u00a0/g, " ") : t.data, latest: t.data, nbsp: !entry.exact });
      });
    }
    return tracked;
  };
  /** A layout's text: the whole of it, across its marks, is one text to the editor. */
  const partNameOf = (el: Element): string | undefined => partAround(el)?.getAttribute("data-lst-part") ?? undefined;
  const richEditable = (rich: HTMLElement): { owner: HTMLElement; tracked: Tracked[]; kind: "rich"; nth: number; of: number; target: Record<string, unknown> } | { miss: "code" } => {
    let texts = textsIn(rich);
    // The page's own node goes once the slide drew its own text there.
    const mine = texts.filter((t) => ours.has(t));
    if (mine.length && texts.some((t) => !ours.has(t) && t.data)) {
      for (const t of mine) t.remove();
      texts = texts.filter((t) => !ours.has(t));
    }
    const whole = texts.map((t) => t.data).join("");
    if (/[\n\r]/.test(whole.trim())) return { miss: "code" };
    // An empty text (a new bullet) is typed into through a node of the page's own.
    if (whole === "") {
      let n = texts[0];
      if (!n) {
        n = document.createTextNode("");
        rich.appendChild(n);
        ours.add(n);
      }
      texts = [n];
    } else if (!whole.trim()) return { miss: "code" };
    const all = equalRich(whole);
    const nth = Math.max(0, all.indexOf(rich));
    const part = partNameOf(rich);
    const tracked: Tracked[] = texts.map((t, index) => ({ node: t, owner: t.parentElement!, index, entry: null, original: t.data.replace(/\u00a0/g, " "), latest: t.data, nbsp: false }));
    return { owner: rich, tracked, kind: "rich", nth, of: all.length, target: { kind: "rich", original: whole.replace(/\u00a0/g, " "), nth, of: all.length, ...(part ? { part } : {}) } };
  };
  const editable = (node: Text): { owner: HTMLElement; tracked: Tracked[]; kind: "stamp" | "literal" | "rich"; nth?: number; of?: number; target: Record<string, unknown> } | { miss: "code" | "mixed" } => {
    const root = deckRoot();
    const parentEl = node.parentElement;
    if (!root || !parentEl || !root.contains(parentEl) || inCode(parentEl) || !(parentEl instanceof HTMLElement)) return { miss: "code" };
    const st = stampOf(node);
    if (st) {
      // The whole text of its block is one text to edit (a bold word in a paragraph
      // edits the paragraph), so a place in it means the same wherever it was clicked.
      let owner = st.owner as HTMLElement;
      const block = owner.closest("[data-lst-i],[data-lst-b]");
      for (let up = owner.parentElement?.closest("[data-lst-t]"); up instanceof HTMLElement && root.contains(up) && up.closest("[data-lst-i],[data-lst-b]") === block && !inCode(up); up = up.parentElement?.closest("[data-lst-t]")) owner = up;
      const e = st.entry;
      return { owner, tracked: stampTracked(owner), kind: "stamp", target: { kind: "stamp", file: e.file, from: e.from, to: e.to, exact: e.exact, original: e.exact ? node.data.replace(/\u00a0/g, " ") : node.data } };
    }
    const rich = richRootOf(node);
    if (rich) return richEditable(rich);
    if (parentEl.childNodes.length !== 1 || /[\n\r]/.test(node.data.trim())) return { miss: parentEl.closest("[data-lst-t]") ? "mixed" : "code" };
    const leaves = equalLeaves(node.data);
    const nth = Math.max(0, leaves.indexOf(node));
    const text = node.data.replace(/\u00a0/g, " ");
    const t: Tracked = { node, owner: parentEl, index: 0, entry: null, original: text, latest: node.data, nth, of: leaves.length, nbsp: false };
    return { owner: parentEl, tracked: [t], kind: "literal", target: { kind: "literal", original: text, nth, of: leaves.length } };
  };

  /** The text an object of the slide holds itself (not a part inside it): a layout
   *  part's text, an MDX block's, or a code slide's leaf. */
  const textRootIn = (el: Element): HTMLElement | null => {
    const isPart = el.hasAttribute("data-lst-part");
    // A layout's text may be empty (a new bullet): it is still the one to type in. So
    // is an MDX list item holding only a no-break space (an empty one an editor wrote).
    const own = (c: Element, empty = false) => (isPart ? c.closest("[data-lst-part]") === el : c.closest("[data-lst-i],[data-lst-b]") === el) && !inCode(c) && (/[^ \t\n\r]/.test(c.textContent ?? "") || (empty && c.textContent === ""));
    for (const sel of ["[data-lst-rich]", "[data-lst-t]"]) {
      const empty = sel === "[data-lst-rich]";
      if (el.matches(sel) && own(el, empty)) return el as HTMLElement;
      for (const c of Array.from(el.querySelectorAll(sel))) if (c instanceof HTMLElement && own(c, empty)) return c;
    }
    for (const t of textsIn(el)) {
      const p = t.parentElement;
      if (t.data.trim() && p instanceof HTMLElement && p.childNodes.length === 1 && own(p)) return p;
    }
    return null;
  };
  /** What editing a text root would edit (as a click into it would). */
  const editableRoot = (root: HTMLElement): ReturnType<typeof editable> => {
    if (root.hasAttribute("data-lst-rich")) return richEditable(root);
    if (root.hasAttribute("data-lst-t")) {
      const tracked = stampTracked(root);
      const first = tracked.find((t) => t.owner === root) ?? tracked[0];
      if (!first?.entry) return { miss: "code" };
      const e = first.entry;
      return { owner: root, tracked, kind: "stamp", target: { kind: "stamp", file: e.file, from: e.from, to: e.to, exact: e.exact, original: first.original } };
    }
    const only = root.childNodes.length === 1 && root.firstChild?.nodeType === 3 ? (root.firstChild as Text) : null;
    return only ? editable(only) : { miss: "code" };
  };

  // ---- places in a text, in characters as shown ----

  /** Characters before a point of an element's text. */
  const charsBefore = (root: Node, node: Node, offset: number): number | null => {
    try {
      const r = document.createRange();
      r.setStart(root, 0);
      r.setEnd(node, offset);
      return r.toString().length;
    } catch {
      return null;
    }
  };
  /** The text node and offset at a character of an element's text. `after`: at the
   *  seam of two nodes, the start of the next one (where selected words start). */
  const pointAt = (root: Element, char: number, after: boolean): { node: Text; offset: number } | null => {
    const texts = textsIn(root);
    let n = 0;
    for (let i = 0; i < texts.length; i++) {
      const len = texts[i]!.data.length;
      if (char < n + len || (char === n + len && (!after || i === texts.length - 1))) return { node: texts[i]!, offset: Math.max(0, char - n) };
      n += len;
    }
    const last = texts[texts.length - 1];
    return last ? { node: last, offset: last.data.length } : null;
  };

  // ---- blocks: a heading, a paragraph, a list, a bullet, an image ----

  const blockOf = (el: Element): NonNullable<typeof block> | null => {
    const kind = el.hasAttribute("data-lst-i") ? "item" : "block";
    const m = /^(.+)#(\d+)-(\d+)$/.exec(el.getAttribute(kind === "item" ? "data-lst-i" : "data-lst-b") ?? "");
    return m ? { el, target: { kind, file: m[1]!, from: Number(m[2]), to: Number(m[3]) } } : null;
  };
  /** The innermost stamped block around an element: a bullet before its list. */
  const blockAround = (el: Element | null): NonNullable<typeof block> | null => {
    const root = deckRoot();
    const found = el?.closest("[data-lst-i],[data-lst-b]");
    return found && root && root.contains(found) ? blockOf(found) : null;
  };
  const tagOf = (b: NonNullable<typeof block>) => {
    if (b.target.kind === "item") return "li";
    const el = b.el;
    // A paragraph holding only an image is the image.
    if (el.tagName === "P" && el.children.length === 1 && el.firstElementChild?.tagName === "IMG" && !el.textContent?.trim()) return "img";
    return el.tagName.toLowerCase();
  };
  const selectBlock = (b: NonNullable<typeof block> | null, tell = true) => {
    if (!blocksOn && !layoutOn && b) return;
    if (block?.el !== b?.el) block?.el.removeAttribute("data-lst-block");
    block = b;
    if (b) group = null;
    b?.el.setAttribute("data-lst-block", "");
    if (b && sized) unpickSized(false);
    if (b && part) selectPart(null);
    draw();
    if (b) keepDrawing();
    if (!tell) return;
    if (!b) return post({ type: "edit-hit", how: "none", seq: ++seq, slide: slideIndex(), of: "block" });
    post({ type: "edit-hit", how: "pick", seq: ++seq, slide: slideIndex(), what: { ...b.target, tag: tagOf(b) }, rect: rectOf(boxOf(b.el)), vw: vw(), vh: vh(), mods });
  };
  /** Select the block the editor asked for once the slide shows it (after a move). */
  const trySelectBlock = () => {
    const w = wantBlock;
    const root = deckRoot();
    if (!w || !root) return;
    if (Date.now() > w.until) {
      wantBlock = null;
      return;
    }
    const attr = w.kind === "item" ? "data-lst-i" : "data-lst-b";
    for (const el of Array.from(root.querySelectorAll(`[${attr}]`))) {
      // Kept until it runs out: an element of the old slide can have the same range
      // for a moment, and the new one is selected once it replaces it.
      if (el.getAttribute(attr) === `${w.file}#${w.from}-${w.to}` && (el !== block?.el || w.same)) {
        wantBlock = null;
        selectBlock(blockOf(el));
        return;
      }
    }
  };

  // ---- layout: dragging and resizing a part ----
  //
  // The selected block (its top-level block when a bullet is selected) or a picked
  // part sized by its props (a chart's svg, an image with width and height) gets a
  // frame with corner handles, and a press anywhere on it drags it. A drag shows the
  // part at its new place at once (CSS translate, width and height; a chart scales
  // until it is rebuilt at its new size) and sends only numbers: how far the top-left
  // corner moved and the new size, in canvas pixels. The editor works out the change from the file; on a
  // refusal the part goes back.

  const CANVAS_W = 1280;
  const CANVAS_H = 720;
  const GRID = 8;
  /** A pointer has to travel this far (screen px) before a press becomes a drag. */
  const DRAG_START = 4;
  /** Snap distance to the canvas's edges and centre, and the part's own place, in screen px. */
  const SNAP = 6;
  type SizedTarget = { kind: "sized"; width: number; height: number; nth: number; of: number };
  type BlockTarget = { kind: "block"; file: string; from: number; to: number };
  /** A part of the slide's layout, by the name the layout marks it with. */
  type PartTarget = { kind: "part"; part: string };
  /** The layout part the person selected, and what the editor allows with it (null:
   *  not answered yet; a drag may start, the editor decides when it ends). */
  let part: { el: HTMLElement; name: string; seq: number; allow: { move: boolean; resize: boolean } | null; handles?: "text" | "picture" | "box" | "line" } | null = null;
  // The part names the editor reads (a test keeps this the editor's own pattern).
  const PART_NAME = /^[a-z]{1,20}(\.[a-z]{1,20})?(\.\d{1,2}(\.[a-z]{1,20})?)?$/;
  // An item of the free layer (`layer.t1`), named by its own id (the editor's pattern too).
  const LAYER_PART = /^layer\.([A-Za-z0-9][A-Za-z0-9-]{0,31})$/;
  /** The innermost layout part around an element, or the layer item it is in. */
  const partAround = (el: Element | null): HTMLElement | null => {
    const root = deckRoot();
    const p = el?.closest("[data-lst-part]");
    const name = p?.getAttribute("data-lst-part") ?? "";
    return (p instanceof HTMLElement || (p instanceof SVGElement && LAYER_PART.test(name))) && root && root.contains(p) && (PART_NAME.test(name) || LAYER_PART.test(name)) ? (p as HTMLElement) : null;
  };
  /** The item of the free layer an element is in (it takes the press before a block or
   *  a chart around or under it: it is drawn in front of them). */
  const layerItemAround = (el: Element | null): HTMLElement | null => {
    const p = el?.closest("[data-lst-layer] [data-lst-part]");
    return p && (p instanceof HTMLElement || p instanceof SVGElement) && LAYER_PART.test(p.getAttribute("data-lst-part") ?? "") && deckRoot()?.contains(p) ? (p as HTMLElement) : null;
  };
  /** Whether an element is laid out but not drawn: a part kept in its space (a part
   *  placed freely), unless Edit mode shows it because its text box went. */
  const undrawn = (el: Element): boolean => getComputedStyle(el).visibility === "hidden" && !el.closest("[data-lst-kept-shown]");
  /** The parts and items at a point of the slide, front to back as the deck paints them
   *  (an item behind the layout's content after the content's parts there). */
  const stackAt = (x: number, y: number): HTMLElement[] => {
    const root = deckRoot();
    const out: HTMLElement[] = [];
    if (!root || !layoutOn) return out;
    for (const el of document.elementsFromPoint(x, y)) {
      if (!root.contains(el)) continue;
      const p = layerItemAround(el) ?? partAround(el);
      if (p && !out.includes(p) && !undrawn(p) && !p.closest("[hidden]")) out.push(p);
      if (out.length >= 24) break;
    }
    return out;
  };
  /** An item of the free layer at a point where nothing of the layout's is: one behind
   *  the layout's content shows through its empty places, under the content's box. */
  const itemBehindAt = (x: number, y: number): HTMLElement | null => stackAt(x, y).find((el) => el.closest('[data-lst-layer="behind"]')) ?? null;
  /** Alt+click, and "Select what is underneath": the next part or item under the
   *  selected one at that point (round again from the front). False when there is
   *  nothing else there. */
  const selectUnder = (x: number, y: number): boolean => {
    const stack = stackAt(x, y);
    if (stack.length === 0) return false;
    const at = part ? stack.indexOf(part.el) : -1;
    const next = stack[(at + 1) % stack.length]!;
    if (next === part?.el) return false;
    if (session) finish(session);
    if (session) return false;
    selectBlock(null, false);
    selectPart(next);
    return true;
  };
  /** Tab and Shift+Tab with a part selected: the slide's parts and items in reading
   *  order (top to bottom, then left to right; a part before what is inside it). */
  const walkParts = (dir: 1 | -1): boolean => {
    const root = deckRoot();
    if (!root || !layoutOn) return false;
    const els: Array<{ el: HTMLElement; top: number; left: number; i: number }> = [];
    Array.from(root.querySelectorAll("[data-lst-part]")).forEach((el, i) => {
      const name = el.getAttribute("data-lst-part") ?? "";
      if (!(el instanceof HTMLElement || el instanceof SVGElement) || (!PART_NAME.test(name) && !LAYER_PART.test(name))) return;
      if (el.closest("[hidden]") || undrawn(el)) return;
      const r = boxOf(el);
      if (r.width < 1 && r.height < 1) return;
      els.push({ el: el as HTMLElement, top: r.top, left: r.left, i });
    });
    if (els.length === 0) return false;
    // Lines within a few pixels of each other read as one row.
    const row = 8 * scaleNow();
    els.sort((a, b) => (Math.abs(a.top - b.top) > row ? a.top - b.top : Math.abs(a.left - b.left) > row ? a.left - b.left : a.i - b.i));
    const at = part ? els.findIndex((e) => e.el === part!.el) : -1;
    const next = els[(at + dir + els.length) % els.length]!.el;
    if (next === part?.el) return false;
    selectBlock(null, false);
    selectPart(next);
    return true;
  };
  const partNamed = (name: string): HTMLElement | null => {
    const root = deckRoot();
    if (!root) return null;
    // A line or an arrow of the free layer is an SVG element: selected all the same.
    for (const el of Array.from(root.querySelectorAll("[data-lst-part]"))) if (el.getAttribute("data-lst-part") === name && (el instanceof HTMLElement || el instanceof SVGElement)) return el as HTMLElement;
    return null;
  };
  /** Select a layout part (null: none); the editor answers edit-select. */
  function selectPart(el: HTMLElement | null, tell = true): void {
    if (el && part?.el === el) return;
    if (el && !layoutOn) return;
    part?.el.removeAttribute("data-lst-block");
    const had = part;
    part = null;
    if (!el) {
      draw();
      if (had && tell) post({ type: "edit-hit", how: "none", seq: ++seq, slide: slideIndex(), of: "part" });
      return;
    }
    if (block) selectBlock(null, false);
    if (sized) unpickSized(false);
    group = null;
    const id = ++seq;
    part = { el, name: el.getAttribute("data-lst-part")!, seq: id, allow: null };
    el.setAttribute("data-lst-block", "");
    // A pick that replaces the selection: a part added with Shift goes as its own hit (addHit).
    post({ type: "edit-hit", how: "pick", seq: id, slide: slideIndex(), what: { kind: "part", part: part.name }, rect: rectOf(boxOf(el)), vw: vw(), vh: vh(), mods: NO_MODS });
    draw();
    keepDrawing();
  }
  /** The editor offers drag and resize (it said so with Edit mode). */
  let layoutOn = false;
  /** Where the last right click on the slide was: what "Select what is underneath" looks under. */
  let lastMenuAt: { x: number; y: number } | null = null;
  const NO_MODS = { shift: false, alt: false, mod: false };
  /** Several parts the editor selected, by name (found on the slide at each draw):
   *  a frame on each, no handles. Only the editor sets it; the page reports what the
   *  person does with Shift, Ctrl or Cmd, or a box drawn on empty slide. */
  let group: { slide: number; names: string[] } | null = null;
  const groupEls = (): HTMLElement[] => (group && on && layoutOn && slideIndex() === group.slide ? group.names.map(partNamed).filter((e): e is HTMLElement => !!e && e.isConnected) : []);
  const inGroup = (el: Element | null): boolean => !!el && !!group && groupEls().some((g) => g === el);
  /** The arrow keys on a group: one move for all, sent once the keys rest. */
  let groupNudge: { dx: number; dy: number; timer: ReturnType<typeof setTimeout>; saved: Saved[]; items: Array<{ el: HTMLElement; off: [number, number] }>; names: string[] } | null = null;
  /** A part sized by its props the person picked, and what the editor allows with it. */
  let sized: { el: Element; target: SizedTarget; seq: number; allow: { move: boolean; resize: boolean } | null } | null = null;
  /** A part to pick again once the slide shows it at its new size. */
  let wantSized: { width: number; height: number; until: number } | null = null;
  interface Saved {
    el: HTMLElement | SVGElement;
    translate: string;
    width: string;
    height: string;
    scale: string;
    origin: string;
    maxHeight: string;
  }
  interface Gesture {
    /** `end`: one end of a line or an arrow (its corner says which: start or end). */
    kind: "move" | "resize" | "end";
    /** Which corner a resize pulls: n/s and w/e. */
    corner: string;
    pointer: number;
    x0: number;
    y0: number;
    target: BlockTarget | SizedTarget | PartTarget;
    /** What moves (the block, or the Box around a chart) and what resizes. */
    moveEl: HTMLElement | SVGElement;
    sizeEl: HTMLElement | SVGElement;
    /** The resize goes to the part's own size props (a chart): scale it meanwhile. */
    scaleSize: boolean;
    /** Where the moving part's box is on the canvas, its offset now, and the sized part's size. */
    left: number;
    top: number;
    width: number;
    height: number;
    offX: number;
    offY: number;
    sw: number;
    sh: number;
    /** Where the sized part's top-left corner is on the canvas (a resize's edges snap from it). */
    sl: number;
    st: number;
    dx: number;
    dy: number;
    w: number | undefined;
    h: number | undefined;
    movedX: boolean;
    movedY: boolean;
    /** The height stopped at the room the layout leaves the part (a picture over its caption). */
    capped?: boolean;
    saved: Saved[];
    /** The boxes of the slide's other parts on the canvas, which a move and a resize's
     *  edges snap to (empty for a line's end). */
    others: Array<{ x: number; y: number; w: number; h: number }>;
    /** Dragging an item of a list (`bullets.2`): its list's items in order, the part
     *  around them, and where it would land when let go inside that part (its place
     *  counted without it; null: outside, or where it is now, so it moves freely). */
    order: { index: number; items: HTMLElement[]; around: HTMLElement; to: number | null } | null;
  }
  let press: { x: number; y: number; pointer: number; el: Element } | null = null;
  let gesture: Gesture | null = null;
  /** A change sent and not answered yet: its previews, kept or put back on the answer. */
  let inflightLayout: { seq: number; saved: Saved[]; sizeEl: Element | null; scaleSize: boolean; until: number } | null = null;
  let nudge: { dx: number; dy: number; timer: ReturnType<typeof setTimeout>; g: Gesture } | null = null;
  /** The click that ends a drag is not a click. */
  let swallowClick = false;
  const smallTouch = () => !matchMedia("(any-pointer: fine)").matches && Math.min(screen.width, screen.height) < 700;

  const scaleNow = () => {
    const r = deckRoot()?.getBoundingClientRect();
    return r && r.width > 0 ? r.width / CANVAS_W : 1;
  };
  const canvasRect = (el: Element) => {
    const root = deckRoot()!.getBoundingClientRect();
    const r = boxOf(el);
    const s = scaleNow();
    return { left: (r.left - root.left) / s, top: (r.top - root.top) / s, width: r.width / s, height: r.height / s };
  };
  const numAttr = (el: Element, name: string): number | null => {
    const v = el.getAttribute(name);
    return v !== null && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null;
  };
  /** A part sized by its props under an element: an outermost svg or an image that
   *  states its width and height. */
  const sizedAround = (el: Element | null): Element | null => {
    const root = deckRoot();
    if (!root || !el || !root.contains(el) || el.closest("[data-lst-layer]")) return null;
    let svg: Element | null = el.closest("svg");
    while (svg?.parentElement?.closest("svg")) svg = svg.parentElement.closest("svg");
    const part = svg ?? (el.tagName === "IMG" ? el : null);
    return part && root.contains(part) && numAttr(part, "width") !== null && numAttr(part, "height") !== null ? part : null;
  };
  /** Every part of one size on the slide, in page order. */
  const sizedLike = (width: number, height: number): Element[] => {
    const root = deckRoot();
    if (!root) return [];
    return Array.from(root.querySelectorAll("svg[width][height], img[width][height]")).filter((e) => !e.parentElement?.closest("svg") && !e.closest("[data-lst-layer]") && numAttr(e, "width") === width && numAttr(e, "height") === height);
  };
  const sizedTarget = (el: Element): SizedTarget | null => {
    const width = numAttr(el, "width");
    const height = numAttr(el, "height");
    if (width === null || height === null) return null;
    const all = sizedLike(width, height);
    const nth = all.indexOf(el);
    return nth < 0 ? null : { kind: "sized", width, height, nth, of: all.length };
  };
  /** The top-level block of the selection (a bullet's list). */
  const layoutBlock = (): { el: HTMLElement | SVGElement; target: BlockTarget } | null => {
    if (!block) return null;
    if (block.target.kind === "block") return { el: block.el as HTMLElement, target: { kind: "block", file: block.target.file, from: block.target.from, to: block.target.to } };
    const top = block.el.parentElement?.closest("[data-lst-b]");
    const b = top ? blockOf(top) : null;
    return b && b.target.kind === "block" ? { el: top as HTMLElement, target: { kind: "block", file: b.target.file, from: b.target.from, to: b.target.to } } : null;
  };
  /** The one sized part a Box holds (a chart moved by hand). */
  const sizedChild = (el: Element): Element | null => {
    if (!el.hasAttribute("data-box") || el.children.length !== 1) return null;
    const c = el.firstElementChild!;
    return (c.tagName.toLowerCase() === "svg" || c.tagName === "IMG") && numAttr(c, "width") !== null && numAttr(c, "height") !== null ? c : null;
  };
  /** What the frame is drawn around, and what it allows. */
  const layoutPart = (): { moveEl: HTMLElement | SVGElement; sizeEl: HTMLElement | SVGElement; scaleSize: boolean; target: BlockTarget | SizedTarget | PartTarget; move: boolean; resize: boolean } | null => {
    if (!on || !layoutOn || smallTouch()) return null;
    if (sized) {
      if (!sized.allow || !sized.el.isConnected) return null;
      const box = sized.el.parentElement?.hasAttribute("data-box") && sized.el.parentElement.children.length === 1 ? sized.el.parentElement : null;
      // A chart a layout's part holds alone moves with that part.
      const wrap = box ? null : partAround(sized.el.parentElement);
      const holds = !!wrap && Array.from(wrap.querySelectorAll("svg[width][height], img[width][height]")).filter((e) => !e.parentElement?.closest("svg")).length === 1;
      return { moveEl: (box ?? (holds ? wrap! : sized.el)) as HTMLElement, sizeEl: sized.el as SVGElement, scaleSize: true, target: sized.target, move: sized.allow.move, resize: sized.allow.resize };
    }
    if (part) {
      if (!part.el.isConnected) return null;
      const allow = part.allow ?? { move: true, resize: true };
      // A shape draws itself at its numbers: scaled while it is resized, as a chart is.
      const inner = part.handles === "box" && part.el.firstElementChild instanceof SVGElement ? part.el.firstElementChild : null;
      return { moveEl: part.el, sizeEl: inner ?? part.el, scaleSize: !!inner, target: { kind: "part", part: part.name }, move: allow.move, resize: allow.resize && part.handles !== "line" };
    }
    const b = layoutBlock();
    if (!b || !b.el.isConnected) return null;
    const inner = sizedChild(b.el);
    return { moveEl: b.el, sizeEl: (inner ?? b.el) as HTMLElement, scaleSize: !!inner, target: b.target, move: true, resize: true };
  };

  /** Whether an element is inside the frame drawn around the picked chart, where
   *  that frame is the part or Box that holds it rather than the chart itself. */
  const onPickedFrame = (el: Element | null): boolean => {
    if (!sized || !el) return false;
    const lp = layoutPart();
    return !!lp && lp.target.kind === "sized" && lp.moveEl !== sized.el && lp.moveEl.contains(el);
  };

  // The frame, its handles, the guides and the size label: one layer over the page,
  // outside the deck's root, so nothing of it is stamped or picked.
  const layer = document.createElement("div");
  layer.setAttribute("data-lst-layout", "");
  layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;contain:strict";
  const frameBox = document.createElement("div");
  frameBox.style.cssText = "position:fixed;border:1.5px solid #c8a96a;border-radius:2px;display:none;box-sizing:border-box";
  layer.appendChild(frameBox);
  const handles = new Map<string, HTMLDivElement>();
  for (const c of ["nw", "ne", "sw", "se", "n", "s", "e", "w", "start", "end"]) {
    const h = document.createElement("div");
    h.setAttribute("data-lst-handle", c);
    h.style.cssText = "position:absolute;pointer-events:auto;background:#c8a96a;border:1.5px solid #10140e;box-sizing:border-box;touch-action:none";
    frameBox.appendChild(h);
    handles.set(c, h);
  }
  const guideX = document.createElement("div");
  const guideY = document.createElement("div");
  // Pink and dashed with a dark edge: seen on light and dark slides and on gold alike.
  guideX.style.cssText = "position:fixed;top:0;width:0;border-left:1px dashed #e0559b;box-shadow:1px 0 0 rgba(16,20,14,0.45);display:none";
  guideY.style.cssText = "position:fixed;left:0;height:0;border-top:1px dashed #e0559b;box-shadow:0 1px 0 rgba(16,20,14,0.45);display:none";
  const label = document.createElement("div");
  label.style.cssText = "position:fixed;display:none;padding:2px 6px;border-radius:4px;background:#10140e;color:#e9e6d7;font:600 11px/1.4 system-ui,sans-serif;white-space:nowrap";
  // A line or an arrow's end being dragged: the line it will be, from its other end.
  const endLine = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  endLine.setAttribute("style", "position:fixed;inset:0;width:100%;height:100%;overflow:visible;display:none");
  const endStroke = document.createElementNS("http://www.w3.org/2000/svg", "line");
  endStroke.setAttribute("stroke", "#c8a96a");
  endStroke.setAttribute("stroke-width", "2");
  endStroke.setAttribute("stroke-dasharray", "6 4");
  endLine.appendChild(endStroke);
  const dropLine = document.createElement("div");
  dropLine.style.cssText = "position:fixed;display:none;border-radius:2px;background:#c8a96a;box-shadow:0 0 0 1px #10140e";
  layer.append(guideX, guideY, label, dropLine, endLine);
  /** The frames of a group, one per part, made as needed. */
  const groupFrames: HTMLDivElement[] = [];
  const marqueeBox = document.createElement("div");
  marqueeBox.style.cssText = "position:fixed;display:none;border:1px dashed #c8a96a;background:rgba(200,169,106,0.12);box-sizing:border-box";
  layer.appendChild(marqueeBox);
  const drawGroup = () => {
    const els = groupEls();
    while (groupFrames.length < els.length) {
      const f = document.createElement("div");
      f.setAttribute("data-lst-group-frame", "");
      f.style.cssText = "position:fixed;border:1.5px solid #c8a96a;border-radius:2px;box-sizing:border-box;display:none";
      layer.appendChild(f);
      groupFrames.push(f);
    }
    if (els.length) mountLayer();
    groupFrames.forEach((f, i) => {
      const el = els[i];
      if (!el) {
        f.style.display = "none";
        return;
      }
      const r = boxOf(el);
      f.style.display = "block";
      f.style.left = `${r.left - 2}px`;
      f.style.top = `${r.top - 2}px`;
      f.style.width = `${r.width + 4}px`;
      f.style.height = `${r.height + 4}px`;
    });
  };
  const mountLayer = () => {
    if (!layer.isConnected) document.documentElement.appendChild(layer);
  };

  /** What the editor was last told of the selection's place, so it hears of a change once. */
  let lastBox = "";
  /** Tell the editor where the selected part shows now (its frame) and where the
   *  slide's heading is, so its bar sits beside the part and off the heading. Only
   *  between gestures: during a drag the bar is out of the way, and after one the
   *  place counts once the slide shows the change. */
  const tellBox = (r: { left: number; top: number; width: number; height: number }, moveEl: Element | null) => {
    if (gesture || nudge || inflightLayout || groupNudge) return;
    const head = partNamed("title");
    const h = head && moveEl && head !== moveEl && !head.contains(moveEl) && !moveEl.contains(head) ? head.getBoundingClientRect() : null;
    // The selected parts of a layout where the canvas shows them (Align and Distribute
    // compute from these): the selected part, or each of a group.
    const named: Array<[string, Element]> = part ? [[part.name, part.el]] : group ? groupEls().map((el) => [el.getAttribute("data-lst-part") ?? "", el] as [string, Element]) : [];
    const parts = named.filter(([n]) => n).map(([n, el]) => {
      const c = canvasRect(el);
      // Its words' size (a figure's number, or its first text), and the size the layout gives them.
      const words = el.matches("[data-lst-rich]") ? el : (el.querySelector("[data-lst-figure],[data-lst-rich]") ?? el);
      const px = fontPx(words);
      const own = Number(el.getAttribute("data-lst-size"));
      const r2 = (v: number) => Math.round(v * 100) / 100;
      // Words that sit inside the part apart from the rest (a kicker after its rule): where they are.
      const t = words !== el && words.matches("[data-lst-rich]") ? canvasRect(words) : null;
      return { part: n, x: r2(c.left), y: r2(c.top), w: r2(c.width), h: r2(c.height), ...(px ? { px } : {}), ...(own > 0 ? { own } : {}), ...(t ? { words: { x: r2(t.left), y: r2(t.top), w: r2(t.width), h: r2(t.height) } } : {}) };
    });
    const sel = part ? `p${part.seq}` : sized ? `s${sized.seq}` : block ? `b${block.target.file}#${block.target.from}` : group ? `g${group.names.join(" ")}` : "";
    const key = [sel, vw(), vh(), r.left, r.top, r.width, r.height, ...(h ? [h.left, h.top, h.width, h.height] : []), ...parts.flatMap((b) => [b.x, b.y, b.w, b.h, b.px ?? 0])].map((v) => (typeof v === "number" ? Math.round(v) : v)).join(",");
    if (key === lastBox) return;
    lastBox = key;
    post({ type: "edit-box", slide: slideIndex(), rect: { x: r.left, y: r.top, w: r.width, h: r.height }, vw: vw(), vh: vh(), ...(h ? { heading: rectOf(h) } : {}), ...(parts.length ? { parts } : {}) });
  };

  const partHandles = () => part?.handles;
  /** A line's or an arrow's two ends where the slide shows them (screen px): the start
   *  of its line, and the tip of its head (or the end of its line). */
  const lineEnds = (el: Element): [{ x: number; y: number }, { x: number; y: number }] | null => {
    const svg = el instanceof SVGSVGElement ? el : el.querySelector("svg");
    const ln = svg?.querySelector("line");
    if (!svg || !ln) return null;
    const r = svg.getBoundingClientRect();
    const w = numAttr(svg, "width");
    if (!w || r.width <= 0) return null;
    const k = r.width / w;
    const at = (x: number, y: number) => ({ x: r.left + x * k, y: r.top + y * k });
    const n = (name: string) => Number(ln.getAttribute(name));
    const tip = svg.querySelector("polygon")?.getAttribute("points")?.split(" ")[0]?.split(",").map(Number);
    const end = tip && tip.length === 2 && tip.every(Number.isFinite) ? at(tip[0]!, tip[1]!) : at(n("x2"), n("y2"));
    return [at(n("x1"), n("y1")), end];
  };

  let drawQueued = false;
  const draw = () => {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      drawGroup();
      if (groupNudge || groupDrag || (group && inflightLayout)) draw();
      const p = layoutPart();
      if (!p) {
        frameBox.style.display = "none";
        // A group: the box around its parts, and where each of them is.
        const els = groupEls();
        if (els.length) {
          const rs = els.map((el) => el.getBoundingClientRect());
          const left = Math.min(...rs.map((r) => r.left));
          const top = Math.min(...rs.map((r) => r.top));
          tellBox({ left, top, width: Math.max(...rs.map((r) => r.right)) - left, height: Math.max(...rs.map((r) => r.bottom)) - top }, null);
        }
        return;
      }
      mountLayer();
      const part = boxOf((p.scaleSize ? p.sizeEl : p.moveEl));
      const fine = matchMedia("(any-pointer: fine)").matches;
      const size = fine ? 10 : 20;
      // Kept on the slide: a part that sticks out (a wide heading moved right)
      // keeps handles that can be reached; pulling them still counts from its edges.
      const view = deckRoot()?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
      const pad = size / 2 + 2;
      const left = Math.max(part.left, view.left + pad);
      const top = Math.max(part.top, view.top + pad);
      const right = Math.min(part.right, view.right - pad);
      const bottom = Math.min(part.bottom, view.bottom - pad);
      const r = { left, top, width: Math.max(right - left, size * 3), height: Math.max(bottom - top, size * 2) };
      frameBox.style.display = "block";
      frameBox.style.left = `${r.left - 2}px`;
      frameBox.style.top = `${r.top - 2}px`;
      frameBox.style.width = `${r.width + 4}px`;
      frameBox.style.height = `${r.height + 4}px`;
      tellBox(r, p.moveEl);
      // A layer item's handles: a text box its sides (its width), a picture and a shape
      // corners and sides, a line or an arrow one at each end.
      const kind = p.target.kind === "part" ? partHandles() : undefined;
      const ends = kind === "line" ? lineEnds(p.moveEl) : null;
      for (const [c, h] of handles) {
        const side = c.length === 1;
        const end = c === "start" || c === "end";
        // Without a move, only the bottom-right corner resizes (the top-left stays).
        const shown = end ? !!ends && p.move : kind === "line" ? false : kind === "text" ? p.resize && (c === "e" || c === "w") : side ? p.resize && p.move && (kind === "picture" || kind === "box") : p.resize && (p.move || c === "se");
        h.style.display = shown ? "block" : "none";
        if (!shown) continue;
        h.style.width = `${size}px`;
        h.style.height = `${size}px`;
        h.style.borderRadius = end ? "50%" : "2px";
        h.style.cursor = end ? "crosshair" : c === "n" || c === "s" ? "ns-resize" : c === "e" || c === "w" ? "ew-resize" : c === "nw" || c === "se" ? "nwse-resize" : "nesw-resize";
        const half = -size / 2 - 1;
        if (end) {
          const pt = c === "start" ? ends![0] : ends![1];
          h.style.left = `${pt.x - r.left + 2 - size / 2}px`;
          h.style.top = `${pt.y - r.top + 2 - size / 2}px`;
          h.style.right = "";
          h.style.bottom = "";
          continue;
        }
        h.style.left = c.endsWith("w") ? `${half}px` : side && (c === "n" || c === "s") ? `calc(50% - ${size / 2}px)` : "";
        h.style.right = c.endsWith("e") ? `${half}px` : "";
        h.style.top = c.startsWith("n") ? `${half}px` : side && (c === "e" || c === "w") ? `calc(50% - ${size / 2}px)` : "";
        h.style.bottom = c.startsWith("s") ? `${half}px` : "";
      }
      // Kept up to date while the part animates or the page resizes.
      if (gesture || inflightLayout || nudge) draw();
    });
  };
  let ticking = false;
  /** Follow the part while it is selected (it animates, the page resizes). */
  const keepDrawing = () => {
    if (ticking) return;
    ticking = true;
    const tick = () => {
      draw();
      if (layoutPart() || group) setTimeout(tick, 250);
      else ticking = false;
    };
    tick();
  };

  const save = (el: HTMLElement | SVGElement): Saved => ({ el, translate: el.style.translate, width: el.style.width, height: el.style.height, scale: el.style.scale, origin: el.style.transformOrigin, maxHeight: el.style.maxHeight });
  const restore = (list: Saved[]) => {
    for (const s of list) {
      s.el.style.translate = s.translate;
      s.el.style.width = s.width;
      s.el.style.height = s.height;
      s.el.style.scale = s.scale;
      s.el.style.transformOrigin = s.origin;
      s.el.style.maxHeight = s.maxHeight;
    }
  };
  /** The CSS translate an element shows now, in canvas px (its own, or a Box's). */
  const offsetOf = (el: Element): [number, number] => {
    const t = getComputedStyle(el).translate;
    if (!t || t === "none") return [0, 0];
    const [a, b] = t.split(/\s+/).map((v) => parseFloat(v));
    return [Number.isFinite(a) ? a! : 0, Number.isFinite(b) ? b! : 0];
  };

  const beginGesture = (kind: "move" | "resize" | "end", corner: string, e: { clientX: number; clientY: number; pointerId: number }): Gesture | null => {
    const p = layoutPart();
    if (!p || inflightLayout || ((kind === "move" || kind === "end") && !p.move) || (kind === "resize" && !p.resize)) return null;
    // Typing in progress is saved first; the change after it is planned on the saved file.
    if (session) finish(session);
    const r = canvasRect(p.moveEl);
    const sr = canvasRect(p.sizeEl);
    const [offX, offY] = offsetOf(p.moveEl);
    const saved = [save(p.moveEl)];
    if (p.sizeEl !== p.moveEl) saved.push(save(p.sizeEl));
    const order = kind === "move" && p.target.kind === "part" && e.pointerId !== -1 ? listOf(p.target.part, p.moveEl as HTMLElement) : null;
    const others = kind !== "end" && e.pointerId !== -1 ? otherBoxes(p.moveEl) : [];
    return { kind, corner, pointer: e.pointerId, x0: e.clientX, y0: e.clientY, target: p.target, moveEl: p.moveEl, sizeEl: p.sizeEl, scaleSize: p.scaleSize, left: r.left, top: r.top, width: r.width, height: r.height, offX, offY, sw: sr.width, sh: sr.height, sl: sr.left, st: sr.top, dx: 0, dy: 0, w: undefined, h: undefined, movedX: false, movedY: false, saved, others, order };
  };

  /** The boxes of the slide's other parts (the layout's parts, the free layer's items,
   *  an MDX slide's top-level blocks) on the canvas, for a drag of `el` to snap to:
   *  not `el`, nothing inside it and nothing around it, nothing that does not show. */
  const otherBoxes = (el: Element | Element[]): Array<{ x: number; y: number; w: number; h: number }> => {
    const root = deckRoot();
    if (!root) return [];
    const mine = Array.isArray(el) ? el : [el];
    const out: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const o of Array.from(root.querySelectorAll("[data-lst-part], [data-lst-b]"))) {
      if (mine.some((m) => o === m || o.contains(m) || m.contains(o))) continue;
      if (o.hasAttribute("data-lst-b") && !o.hasAttribute("data-lst-part") && o.parentElement?.closest("[data-lst-b]")) continue;
      // Laid out but not drawn (a part placed freely keeps its space so): nothing to line up with.
      if (undrawn(o)) continue;
      const b = canvasRect(o);
      if (b.width < 1 || b.height < 1) continue;
      out.push({ x: b.left, y: b.top, w: b.width, h: b.height });
      if (out.length >= 200) break;
    }
    return out;
  };

  /** A selected item of a list (`bullets.2`, `left.bullets.0`, `stat.1`): the items
   *  of its list in order and the part around all of them, or null. */
  const listOf = (name: string, el: HTMLElement): Gesture["order"] => {
    const m = /^(.+)\.(\d{1,2})$/.exec(name);
    const root = deckRoot();
    if (!m || !root) return null;
    const around = partAround(el.parentElement);
    if (!around) return null;
    const items: HTMLElement[] = [];
    for (let i = 0; i < 100; i++) {
      const it = partNamed(`${m[1]}.${i}`);
      if (!it) break;
      if (!around.contains(it)) return null;
      items.push(it);
    }
    const index = Number(m[2]);
    return items.length >= 2 && items[index] === el ? { index, items, around, to: null } : null;
  };

  /** Where a dragged item lands among the others of its list, at the pointer: before
   *  the nearest one, or after it when the pointer is past its middle (along a row
   *  when the pointer is beside it, down the list otherwise). */
  const landing = (o: NonNullable<Gesture["order"]>, x: number, y: number): number | null => {
    const r = o.around.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    const others = o.items.filter((_, i) => i !== o.index);
    let best = -1;
    let dist = Infinity;
    others.forEach((it, i) => {
      const b = it.getBoundingClientRect();
      const d = Math.hypot(x - (b.left + b.width / 2), y - (b.top + b.height / 2));
      if (d < dist) {
        dist = d;
        best = i;
      }
    });
    if (best < 0) return null;
    const b = others[best]!.getBoundingClientRect();
    const beside = y >= b.top && y <= b.bottom;
    const after = beside ? x > b.left + b.width / 2 : y > b.top + b.height / 2;
    return best + (after ? 1 : 0);
  };

  /** The line where a dragged item would land (null: none). */
  const showDrop = (o: Gesture["order"]) => {
    if (!o || o.to === null) {
      dropLine.style.display = "none";
      return;
    }
    const others = o.items.filter((_, i) => i !== o.index);
    const next = others[o.to];
    const prev = others[o.to - 1];
    const ref = (next ?? prev)!.getBoundingClientRect();
    const a = o.around.getBoundingClientRect();
    // Items side by side (figures in a row): a line between them, down; else across.
    const row = !!next && !!prev && Math.abs(next.getBoundingClientRect().top - prev.getBoundingClientRect().top) < 4;
    dropLine.style.display = "block";
    if (row) {
      const x = (prev!.getBoundingClientRect().right + next!.getBoundingClientRect().left) / 2;
      Object.assign(dropLine.style, { left: `${x - 1.5}px`, top: `${ref.top}px`, width: "3px", height: `${ref.height}px` });
    } else {
      const y = next ? (prev ? (prev.getBoundingClientRect().bottom + ref.top) / 2 : ref.top - 4) : ref.bottom + 4;
      Object.assign(dropLine.style, { left: `${a.left}px`, top: `${y - 1.5}px`, width: `${a.width}px`, height: "3px" });
    }
  };

  /** Where a move lands on each axis: snapped to the slide's edges and middle, the
   *  edges and centres of its other parts and its own place (the nearest within a few
   *  screen pixels), else its offset on the grid; Alt: where the pointer is. An axis
   *  the pointer has not gone along stays where it is (a drag to the right does not
   *  pull the part up or down onto a line). */
  type Gaps = Array<{ from: number; to: number; across: number }>;
  const snapMove = (g: Gesture, rx: number, ry: number, free: boolean): { x: { d: number; line: number | null; gaps?: Gaps }; y: { d: number; line: number | null; gaps?: Gaps } } => {
    const hit = free ? null : keys.snap({ x: g.left, y: g.top, w: g.width, h: g.height }, { x: rx, y: ry }, { x: g.movedX, y: g.movedY }, g.others, { lines: { x: [0, CANVAS_W / 2, CANVAS_W], y: [0, CANVAS_H / 2, CANVAS_H] }, home: { x: g.left - g.offX, y: g.top - g.offY }, scale: scaleNow(), px: SNAP });
    const axis = (moved: boolean, d: number, off: number, s: { d: number; line: number; gaps?: Gaps } | null): { d: number; line: number | null; gaps?: Gaps } => {
      if (!moved) return { d: 0, line: null };
      if (free) return { d: Math.round(d), line: null };
      if (s) return s;
      // Otherwise the offset itself lands on the grid, so the source says round numbers.
      return { d: Math.round((off + d) / GRID) * GRID - off, line: null };
    };
    return { x: axis(g.movedX, rx, g.offX, hit?.x ?? null), y: axis(g.movedY, ry, g.offY, hit?.y ?? null) };
  };
  const showGuides = (x: number | null, y: number | null) => {
    const root = deckRoot()?.getBoundingClientRect();
    const s = scaleNow();
    guideX.style.display = x !== null && root ? "block" : "none";
    guideY.style.display = y !== null && root ? "block" : "none";
    // Across the slide only, where the line it met is.
    if (root && x !== null) Object.assign(guideX.style, { left: `${root.left + x * s}px`, top: `${root.top}px`, height: `${root.height}px` });
    if (root && y !== null) Object.assign(guideY.style, { top: `${root.top + y * s}px`, left: `${root.left}px`, width: `${root.width}px` });
  };
  /** Equal gaps a move landed on: a short bar across each of them (along the axis it
   *  moved on, at the height or place of the parts beside it). */
  const gapMarks: HTMLDivElement[] = [];
  const showGaps = (gx?: Gaps, gy?: Gaps) => {
    const root = deckRoot()?.getBoundingClientRect();
    const s = scaleNow();
    const all = [...(gx ?? []).map((g) => ({ ...g, h: true })), ...(gy ?? []).map((g) => ({ ...g, h: false }))].slice(0, 8);
    while (gapMarks.length < all.length) {
      const m = document.createElement("div");
      m.setAttribute("data-lst-gap", "");
      m.style.cssText = "position:fixed;display:none;background:#e0559b;box-shadow:0 0 0 1px rgba(16,20,14,0.45)";
      layer.appendChild(m);
      gapMarks.push(m);
    }
    gapMarks.forEach((m, i) => {
      const g = all[i];
      if (!g || !root) {
        m.style.display = "none";
        return;
      }
      m.style.display = "block";
      if (g.h) Object.assign(m.style, { left: `${root.left + g.from * s}px`, top: `${root.top + g.across * s - 1}px`, width: `${Math.max(1, (g.to - g.from) * s)}px`, height: "2px" });
      else Object.assign(m.style, { left: `${root.left + g.across * s - 1}px`, top: `${root.top + g.from * s}px`, width: "2px", height: `${Math.max(1, (g.to - g.from) * s)}px` });
    });
  };
  const showLabel = (g: Gesture | null) => {
    if (!g || g.kind !== "resize") {
      label.style.display = "none";
      return;
    }
    const r = boxOf(g.sizeEl);
    label.style.display = "block";
    label.style.left = `${r.right + 8}px`;
    label.style.top = `${r.bottom + 8}px`;
    label.textContent = `${g.w ?? Math.round(g.sw)} × ${g.h ?? Math.round(g.sh)}`;
  };

  /** Show the gesture's result on the part, as it will look. */
  const preview = (g: Gesture) => {
    g.moveEl.style.translate = `${g.offX + g.dx}px ${g.offY + g.dy}px`;
    if (g.kind !== "resize") return;
    if (g.scaleSize) {
      // A chart draws itself at its size props: scaled until it is rebuilt.
      g.sizeEl.style.transformOrigin = "0 0";
      g.sizeEl.style.scale = `${(g.w ?? g.sw) / g.sw} ${(g.h ?? g.sh) / g.sh}`;
    } else {
      if (g.w !== undefined) g.sizeEl.style.width = `${g.w}px`;
      if (g.h !== undefined) {
        g.sizeEl.style.height = `${g.h}px`;
        // A height set by hand also caps the part where the layout lets it grow (as the
        // part's own style does once it is written).
        g.sizeEl.style.maxHeight = `${g.h}px`;
      }
    }
  };

  /** A resize that pulls a part taller than the layout has room for (a picture over its
   *  caption, which the layout lets shrink to the room) stops at that room. */
  const capHeight = (g: Gesture, keepRatio: boolean) => {
    if (g.kind !== "resize" || g.scaleSize || g.h === undefined || !(g.sizeEl instanceof HTMLElement) || getComputedStyle(g.sizeEl).minHeight !== "0px") return;
    const shown = g.sizeEl.offsetHeight;
    if (!(shown > 0) || g.h <= shown + 1) {
      g.capped = false;
      return;
    }
    g.h = Math.max(8, Math.floor(shown));
    g.capped = true;
    if (keepRatio && g.w !== undefined && g.sw > 0 && g.sh > 0) g.w = Math.min(CANVAS_W, Math.max(8, Math.round(g.h * (g.sw / g.sh))));
    const north = g.corner.startsWith("n");
    const west = g.corner.endsWith("w");
    g.dx = west && g.w !== undefined ? Math.round(g.sw - g.w) : 0;
    g.dy = north ? Math.round(g.sh - g.h) : 0;
    preview(g);
  };

  const track = (g: Gesture, ev: { clientX: number; clientY: number; altKey: boolean; shiftKey?: boolean }) => {
    const s = scaleNow();
    const rx = (ev.clientX - g.x0) / s;
    const ry = (ev.clientY - g.y0) / s;
    const free = ev.altKey;
    if (g.kind === "end") {
      // The end follows the pointer, on the grid unless Alt; the other end stays.
      const step = (v: number) => (free ? Math.round(v) : Math.round(v / GRID) * GRID);
      g.dx = step(rx);
      g.dy = step(ry);
      const ends = lineEnds(g.moveEl);
      if (ends) {
        const [fixed, moving] = g.corner === "start" ? [ends[1], ends[0]] : [ends[0], ends[1]];
        endStroke.setAttribute("x1", String(fixed.x));
        endStroke.setAttribute("y1", String(fixed.y));
        endStroke.setAttribute("x2", String(moving.x + g.dx * s));
        endStroke.setAttribute("y2", String(moving.y + g.dy * s));
        endLine.style.display = "block";
      }
      return;
    }
    if (g.kind === "move") {
      // Once the pointer went along an axis, that axis follows it.
      if (Math.abs(ev.clientX - g.x0) >= 3) g.movedX = true;
      if (Math.abs(ev.clientY - g.y0) >= 3) g.movedY = true;
      const { x: sx, y: sy } = snapMove(g, rx, ry, free);
      g.dx = sx.d;
      g.dy = sy.d;
      if (g.order) {
        // Let go inside the list's own part, an item goes to another place in the list
        // (Alt: it moves freely, as it does outside the part).
        const to = free ? null : landing(g.order, ev.clientX, ev.clientY);
        g.order.to = to === g.order.index ? null : to;
        showDrop(g.order);
      }
      const listed = g.order?.to != null;
      showGuides(listed || sx.gaps ? null : sx.line, listed || sy.gaps ? null : sy.line);
      showGaps(listed ? undefined : sx.gaps, listed ? undefined : sy.gaps);
    } else {
      const west = g.corner.endsWith("w");
      const north = g.corner.startsWith("n");
      const round = (v: number) => (free ? Math.round(v) : Math.round(v / GRID) * GRID);
      // An axis counts once the pointer went along it: a resize to the right does
      // not also write a height. A side handle pulls its own axis only.
      const side = g.corner.length === 1;
      const kind = g.target.kind === "part" && part?.name === g.target.part ? part.handles : undefined;
      if ((!side || g.corner === "e" || g.corner === "w") && (g.w !== undefined || Math.abs(ev.clientX - g.x0) >= 3)) g.w = Math.min(CANVAS_W, Math.max(8, round(g.sw + (west ? -rx : rx))));
      if ((!side || g.corner === "n" || g.corner === "s") && (g.h !== undefined || Math.abs(ev.clientY - g.y0) >= 3)) g.h = Math.min(CANVAS_H, Math.max(8, round(g.sh + (north ? -ry : ry))));
      // The pulled edges snap to the other parts' edges and centres and the slide's (Alt: not).
      const pullX = g.w !== undefined && (!side || g.corner === "e" || g.corner === "w");
      const pullY = g.h !== undefined && (!side || g.corner === "n" || g.corner === "s");
      const edgeX = () => (west ? g.sl + g.sw - g.w! : g.sl + g.w!);
      const edgeY = () => (north ? g.st + g.sh - g.h! : g.st + g.h!);
      let lineX: number | null = null;
      let lineY: number | null = null;
      if (!free && (pullX || pullY)) {
        const hit = keys.edges({ ...(pullX ? { x: edgeX() } : {}), ...(pullY ? { y: edgeY() } : {}) }, g.others, { lines: { x: [0, CANVAS_W / 2, CANVAS_W], y: [0, CANVAS_H / 2, CANVAS_H] }, scale: scaleNow(), px: SNAP });
        if (hit.x && pullX) {
          g.w = Math.min(CANVAS_W, Math.max(8, g.w! + (west ? -hit.x.d : hit.x.d)));
          lineX = hit.x.line;
        }
        if (hit.y && pullY) {
          g.h = Math.min(CANVAS_H, Math.max(8, g.h! + (north ? -hit.y.d : hit.y.d)));
          lineY = hit.y.line;
        }
      }
      // A picture keeps its proportions from a corner (Shift frees them).
      if (kind === "picture" && !side && !ev.shiftKey && g.sw > 0 && g.sh > 0) {
        const ratio = g.sh / g.sw;
        if (g.w !== undefined && (g.h === undefined || Math.abs(rx) >= Math.abs(ry))) g.h = Math.min(CANVAS_H, Math.max(8, Math.round(g.w * ratio)));
        else if (g.h !== undefined) g.w = Math.min(CANVAS_W, Math.max(8, Math.round(g.h / ratio)));
      }
      // Pulling a left or top corner moves that edge: the part's corner follows.
      g.dx = west && g.w !== undefined ? Math.round(g.sw - g.w) : 0;
      g.dy = north && g.h !== undefined ? Math.round(g.sh - g.h) : 0;
      preview(g);
      capHeight(g, kind === "picture" && !side && !ev.shiftKey);
      // A guide where an edge still sits on the line it met (a picture's proportions may
      // have moved the other one off it again).
      if (lineX !== null && (g.w === undefined || Math.abs(edgeX() - lineX) > 0.5)) lineX = null;
      if (lineY !== null && (g.h === undefined || Math.abs(edgeY() - lineY) > 0.5)) lineY = null;
      showGuides(lineX, lineY);
    }
    preview(g);
    showLabel(g);
    draw();
  };

  /** Send a finished gesture (or nudge) to the editor; nothing changed: put it back. */
  const send = (g: Gesture) => {
    showGuides(null, null);
    showGaps();
    showDrop(null);
    if (g.kind === "end") {
      endLine.style.display = "none";
      if ((g.dx === 0 && g.dy === 0) || g.target.kind !== "part") return draw();
      const id = ++seq;
      inflightLayout = { seq: id, saved: [], sizeEl: null, scaleSize: false, until: Date.now() + 8000 };
      post({ type: "edit-drag", phase: "drop", seq: id, slide: slideIndex(), target: g.target, change: { dx: g.dx, dy: g.dy, end: g.corner } });
      draw();
      return;
    }
    if (g.order && g.order.to !== null && g.target.kind === "part") {
      // A new place in the list: the editor moves the item there, and the slide shows
      // it once its file says so; the dragged look goes meanwhile.
      restore(g.saved);
      const id = ++seq;
      inflightLayout = { seq: id, saved: [], sizeEl: null, scaleSize: false, until: Date.now() + 8000 };
      post({ type: "edit-drag", phase: "order", seq: id, slide: slideIndex(), part: g.target.part, to: g.order.to });
      draw();
      return;
    }
    showLabel(null);
    const wChanged = g.kind === "resize" && g.w !== undefined && g.w !== Math.round(g.sw);
    const hChanged = g.kind === "resize" && g.h !== undefined && g.h !== Math.round(g.sh);
    if (g.dx === 0 && g.dy === 0 && !wChanged && !hChanged) {
      restore(g.saved);
      draw();
      return;
    }
    const change: Record<string, number> = { dx: g.dx, dy: g.dy };
    if (wChanged) change.w = g.w!;
    if (hChanged) change.h = g.h!;
    const id = ++seq;
    inflightLayout = { seq: id, saved: g.saved, sizeEl: g.scaleSize ? g.sizeEl : null, scaleSize: g.scaleSize, until: Date.now() + 8000 };
    post({ type: "edit-drag", phase: "drop", seq: id, slide: slideIndex(), target: g.target, change });
    draw();
  };

  /** A chart scaled while it was resized: the scale goes once it is drawn at its
   *  new size (or after a while, when it never is). */
  const settleScale = (el: Element, saved: Saved[]) => {
    const w0 = el.getAttribute("width");
    const h0 = el.getAttribute("height");
    const done = () => {
      mo.disconnect();
      clearTimeout(t);
      const mine = saved.filter((s) => s.el === el);
      for (const s of mine) {
        s.el.style.scale = s.scale;
        s.el.style.transformOrigin = s.origin;
      }
      draw();
    };
    const mo = new MutationObserver(() => {
      if (!el.isConnected || el.getAttribute("width") !== w0 || el.getAttribute("height") !== h0) done();
    });
    mo.observe(el, { attributes: true, attributeFilter: ["width", "height"] });
    const t = setTimeout(done, 10_000);
  };

  const settleLayer = (el: HTMLElement | SVGElement, translate: string) => {
    const was = [el.style.left, el.style.top, el.style.width, el.getAttribute("width")].join("|");
    const done = () => {
      mo.disconnect();
      clearTimeout(t);
      el.style.translate = translate;
      draw();
    };
    const mo = new MutationObserver(() => {
      if (!el.isConnected || [el.style.left, el.style.top, el.style.width, el.getAttribute("width")].join("|") !== was) done();
    });
    mo.observe(el, { attributes: true, attributeFilter: ["style", "width", "height", "viewBox"] });
    const t = setTimeout(done, 10_000);
  };

  const layoutResult = (d: { seq?: unknown; ok?: unknown; select?: unknown; size?: unknown }) => {
    const f = inflightLayout;
    if (!f || f.seq !== d.seq) return;
    inflightLayout = null;
    if (d.ok !== true) {
      restore(f.saved);
      draw();
      return;
    }
    if (f.scaleSize && f.sizeEl) settleScale(f.sizeEl, f.saved);
    // An item of the free layer is drawn by its own numbers (left, top, width), not by
    // an offset: the drag's offset goes once the slide draws it at its new place.
    for (const s of f.saved) if (s.el.hasAttribute("data-lst-part") && s.el.closest("[data-lst-layer]")) settleLayer(s.el, s.translate);
    const sel = d.select as { file?: unknown; from?: unknown; to?: unknown } | undefined;
    const size = d.size as { width?: unknown; height?: unknown } | undefined;
    if (sized && size && typeof size.width === "number" && typeof size.height === "number") {
      // The part has its new size in the file now (the slide follows): asked for by
      // it from here on, and picked again if the slide draws it anew.
      sized.target = { ...sized.target, width: size.width, height: size.height };
      wantSized = { width: size.width, height: size.height, until: Date.now() + 6000 };
      trySized();
    } else if (sized && sel) {
      // A picked part sized by its props (a picture, a chart) moved: it stays the
      // one picked (not the Box around it), found again by its size if the move
      // draws it anew.
    } else if (sel && typeof sel.file === "string" && typeof sel.from === "number" && typeof sel.to === "number") {
      const target = { kind: "block" as const, file: sel.file, from: sel.from, to: sel.to };
      // Its new range from here on (a Box changed in place keeps its element), and
      // selected again where the slide shows it.
      if (block && block.target.kind === "block") block = { el: block.el, target };
      wantBlock = { ...target, until: Date.now() + 6000, same: true };
      trySelectBlock();
    }
    draw();
  };

  const pickSized = (el: Element) => {
    const target = sizedTarget(el);
    if (!target) return;
    selectBlock(null);
    selectPart(null);
    unpickSized(false);
    const id = ++seq;
    group = null;
    sized = { el, target, seq: id, allow: null };
    el.setAttribute("data-lst-sized", "");
    post({ type: "edit-hit", how: "pick", seq: id, slide: slideIndex(), what: target, rect: rectOf(boxOf(el)), vw: vw(), vh: vh(), mods });
    // The same part drawn at another size outside a gesture (an Undo, someone else's
    // change): picked again at that size, so the editor finds it by its size.
    sizedWatch?.disconnect();
    sizedWatch = new MutationObserver(() => {
      const z = sized;
      if (!z || z.el !== el || gesture || inflightLayout) return;
      const w = numAttr(el, "width");
      const h = numAttr(el, "height");
      if (w !== null && h !== null && (w !== z.target.width || h !== z.target.height)) pickSized(el);
    });
    sizedWatch.observe(el, { attributes: true, attributeFilter: ["width", "height"] });
  };
  let sizedWatch: MutationObserver | null = null;
  const unpickSized = (redraw = true) => {
    sizedWatch?.disconnect();
    sizedWatch = null;
    sized?.el.removeAttribute("data-lst-sized");
    sized = null;
    // Let go (Esc, another part): not picked again when it shows at its new size.
    wantSized = null;
    if (redraw) draw();
  };
  const trySized = () => {
    const w = wantSized;
    if (!w) return;
    if (Date.now() > w.until) {
      wantSized = null;
      return;
    }
    const found = sizedLike(w.width, w.height);
    if (found.length !== 1) return;
    wantSized = null;
    // Redrawn in place at its new size: still the picked part.
    if (found[0] === sized?.el) return draw();
    pickSized(found[0]!);
  };

  const nudgeBy = (dx: number, dy: number) => {
    if (!nudge) {
      const g = beginGesture("move", "", { clientX: 0, clientY: 0, pointerId: -1 });
      if (!g) return;
      nudge = { dx: 0, dy: 0, timer: setTimeout(() => {}, 0), g };
    }
    const n = nudge;
    clearTimeout(n.timer);
    n.g.dx += dx;
    n.g.dy += dy;
    preview(n.g);
    draw();
    // One change for a run of key presses.
    n.timer = setTimeout(() => {
      nudge = null;
      send(n.g);
    }, 400);
  };

  /** The arrow keys with several parts selected: each moves by the same amount at once
   *  (a part inside another selected one moves with it), and one change goes to the
   *  editor once the keys rest; on a refusal they go back. */
  const groupNudgeBy = (dx: number, dy: number) => {
    if (inflightLayout || !group) return;
    if (!groupNudge) {
      const els = groupEls();
      const top = els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
      if (top.length === 0) return;
      groupNudge = { dx: 0, dy: 0, timer: setTimeout(() => {}, 0), saved: top.map(save), items: top.map((el) => ({ el, off: offsetOf(el) })), names: group.names.slice() };
    }
    const n = groupNudge;
    clearTimeout(n.timer);
    n.dx += dx;
    n.dy += dy;
    for (const it of n.items) it.el.style.translate = `${it.off[0] + n.dx}px ${it.off[1] + n.dy}px`;
    draw();
    n.timer = setTimeout(() => {
      groupNudge = null;
      if (n.dx === 0 && n.dy === 0) {
        restore(n.saved);
        draw();
        return;
      }
      const id = ++seq;
      inflightLayout = { seq: id, saved: n.saved, sizeEl: null, scaleSize: false, until: Date.now() + 8000 };
      post({ type: "edit-drag", phase: "group", seq: id, slide: slideIndex(), parts: n.names, change: { dx: n.dx, dy: n.dy } });
      draw();
    }, 400);
  };
  const stopGroupNudge = () => {
    if (!groupNudge) return;
    clearTimeout(groupNudge.timer);
    restore(groupNudge.saved);
    groupNudge = null;
  };

  // ---- a drag on one of several selected parts: all of them move ----

  /** The group being dragged: each part's element and its offset when the drag began,
   *  the box around all of them (canvas pixels), the other parts' boxes it snaps to. */
  let groupDrag: {
    pointer: number;
    x0: number;
    y0: number;
    items: Array<{ el: HTMLElement; off: [number, number] }>;
    saved: Saved[];
    names: string[];
    box: { x: number; y: number; w: number; h: number };
    others: Array<{ x: number; y: number; w: number; h: number }>;
    movedX: boolean;
    movedY: boolean;
    dx: number;
    dy: number;
  } | null = null;
  const beginGroupDrag = (pointer: number, x0: number, y0: number): boolean => {
    if (inflightLayout || !group || groupNudge || gesture) return false;
    const els = groupEls();
    // A part inside another selected one moves with that one.
    const top = els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
    if (top.length === 0) return false;
    if (session) finish(session);
    if (session) return false;
    const rs = top.map(canvasRect);
    const x = Math.min(...rs.map((r) => r.left));
    const y = Math.min(...rs.map((r) => r.top));
    const box = { x, y, w: Math.max(...rs.map((r) => r.left + r.width)) - x, h: Math.max(...rs.map((r) => r.top + r.height)) - y };
    groupDrag = { pointer, x0, y0, items: top.map((el) => ({ el, off: offsetOf(el) })), saved: top.map(save), names: group.names.slice(), box, others: otherBoxes(top), movedX: false, movedY: false, dx: 0, dy: 0 };
    return true;
  };
  /** The group follows the pointer: the box around it snaps as one part does (the
   *  slide's edges and middle, the other parts' edges and centres, equal gaps), else
   *  lands on the grid; Alt: where the pointer is. */
  const trackGroup = (ev: { clientX: number; clientY: number; altKey: boolean }) => {
    const g = groupDrag;
    if (!g) return;
    const s = scaleNow();
    const rx = (ev.clientX - g.x0) / s;
    const ry = (ev.clientY - g.y0) / s;
    if (Math.abs(ev.clientX - g.x0) >= 3) g.movedX = true;
    if (Math.abs(ev.clientY - g.y0) >= 3) g.movedY = true;
    const free = ev.altKey;
    const hit = free ? null : keys.snap(g.box, { x: rx, y: ry }, { x: g.movedX, y: g.movedY }, g.others, { lines: { x: [0, CANVAS_W / 2, CANVAS_W], y: [0, CANVAS_H / 2, CANVAS_H] }, scale: s, px: SNAP });
    const axis = (moved: boolean, r: number, a: { d: number } | null) => (!moved ? 0 : free ? Math.round(r) : a ? a.d : Math.round(r / GRID) * GRID);
    g.dx = axis(g.movedX, rx, hit?.x ?? null);
    g.dy = axis(g.movedY, ry, hit?.y ?? null);
    for (const it of g.items) it.el.style.translate = `${it.off[0] + g.dx}px ${it.off[1] + g.dy}px`;
    const hx = g.movedX && !free ? (hit?.x ?? null) : null;
    const hy = g.movedY && !free ? (hit?.y ?? null) : null;
    showGuides(hx && !hx.gaps ? hx.line : null, hy && !hy.gaps ? hy.line : null);
    showGaps(hx?.gaps, hy?.gaps);
    draw();
  };
  /** The group let go: one move for all of them goes to the editor (nothing moved, or
   *  cancelled: they go back). */
  const endGroupDrag = (cancel: boolean) => {
    const g = groupDrag;
    groupDrag = null;
    if (!g) return;
    showGuides(null, null);
    showGaps();
    post({ type: "edit-drag", phase: "end" });
    swallowUntil = Date.now() + 400;
    if (cancel || (g.dx === 0 && g.dy === 0)) {
      restore(g.saved);
      draw();
      return;
    }
    const id = ++seq;
    inflightLayout = { seq: id, saved: g.saved, sizeEl: null, scaleSize: false, until: Date.now() + 8000 };
    post({ type: "edit-drag", phase: "group", seq: id, slide: slideIndex(), parts: g.names, change: { dx: g.dx, dy: g.dy } });
    draw();
  };

  // ---- a new item placed where the person clicks ----

  /** The editor's placing cursor: what goes on the slide and its size (canvas pixels). */
  let placing: { kind: string; w: number; h: number } | null = null;
  /** A press while placing, and where the pointer is now (a drag draws the item's size). */
  let placeDraw: { pointer: number; x0: number; y0: number; x: number; y: number } | null = null;
  const PLACE_KINDS = ["text", "rect", "ellipse", "line", "arrow", "picture", "chart"];
  const setPlacing = (next: { kind: string; w: number; h: number } | null) => {
    placing = next;
    placeDraw = null;
    if (next) document.documentElement.setAttribute("data-lst-placing", "");
    else document.documentElement.removeAttribute("data-lst-placing");
    marqueeBox.style.display = "none";
    endLine.style.display = "none";
  };
  /** A point of the viewport on the slide's canvas, in whole canvas pixels. */
  const canvasPoint = (x: number, y: number): { x: number; y: number } => {
    const r = deckRoot()?.getBoundingClientRect();
    const s = scaleNow();
    return r ? { x: Math.round((x - r.left) / s), y: Math.round((y - r.top) / s) } : { x: 0, y: 0 };
  };
  /** The boxes of what shows on the slide (the innermost parts and blocks, the free
   *  layer's items), on the canvas: what a new item keeps clear of. */
  const contentBoxes = (): Array<{ x: number; y: number; w: number; h: number }> => {
    const root = deckRoot();
    if (!root) return [];
    const out: Array<{ x: number; y: number; w: number; h: number }> = [];
    const all = Array.from(root.querySelectorAll("[data-lst-part], [data-lst-b]"));
    for (const o of all) {
      if (all.some((c) => c !== o && o.contains(c))) continue;
      if (undrawn(o)) continue;
      const b = canvasRect(o);
      if (b.width < 1 || b.height < 1) continue;
      out.push({ x: b.left, y: b.top, w: b.width, h: b.height });
      if (out.length >= 200) break;
    }
    return out;
  };
  /** Where the new item goes: the point (and the size drawn), told to the editor once. */
  const placeAt = (at: { x: number; y: number }, size?: { w: number; h: number }) => {
    setPlacing(null);
    post({ type: "edit-place", phase: "at", slide: slideIndex(), at, ...(size ? { size } : {}) });
  };
  const showPlaceDraw = () => {
    const d = placeDraw;
    const k = placing?.kind;
    if (!d || !k || Math.hypot(d.x - d.x0, d.y - d.y0) < DRAG_START) {
      marqueeBox.style.display = "none";
      endLine.style.display = "none";
      return;
    }
    mountLayer();
    if (k === "line" || k === "arrow") {
      endStroke.setAttribute("x1", String(d.x0));
      endStroke.setAttribute("y1", String(d.y0));
      endStroke.setAttribute("x2", String(d.x));
      endStroke.setAttribute("y2", String(d.y));
      endLine.style.display = "block";
      return;
    }
    Object.assign(marqueeBox.style, { display: "block", left: `${Math.min(d.x0, d.x)}px`, top: `${Math.min(d.y0, d.y)}px`, width: `${Math.abs(d.x - d.x0)}px`, height: `${Math.abs(d.y - d.y0)}px` });
  };
  const endPlaceDraw = () => {
    const d = placeDraw;
    const k = placing?.kind;
    placeDraw = null;
    showPlaceDraw();
    if (!d || !k) return;
    // The browser's click after this press is not a click on the slide.
    swallowUntil = Date.now() + 400;
    const a = canvasPoint(d.x0, d.y0);
    const b = canvasPoint(d.x, d.y);
    const own = { w: placing!.w, h: placing!.h };
    const line = k === "line" || k === "arrow";
    // A click puts it there at its own size; a drag draws it (a line: its two ends).
    // Either way all of it stays on the slide, as the layer's other moves keep it there.
    const p =
      Math.hypot(d.x - d.x0, d.y - d.y0) < DRAG_START
        ? keys.inside(a, own, null, line)
        : line
          ? keys.inside(a, own, { w: b.x - a.x, h: b.y - a.y }, true)
          : keys.inside({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, own, { w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }, false);
    placeAt(p.at, p.size);
  };

  // ---- a box drawn on empty slide: the parts it touches go to the editor ----

  let marquee: { pointer: number; x0: number; y0: number; x: number; y: number; add: boolean } | null = null;
  const marqueeRect = (m: NonNullable<typeof marquee>) => ({ left: Math.min(m.x0, m.x), top: Math.min(m.y0, m.y), right: Math.max(m.x0, m.x), bottom: Math.max(m.y0, m.y) });
  const showMarquee = () => {
    const m = marquee;
    if (!m) {
      marqueeBox.style.display = "none";
      return;
    }
    mountLayer();
    const r = marqueeRect(m);
    Object.assign(marqueeBox.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
  };
  /** The names of the layout's parts that show inside a box (viewport px), in page
   *  order: the parts around and inside them too; the editor decides what it takes. */
  const partsIn = (r: { left: number; top: number; right: number; bottom: number }): string[] => {
    const root = deckRoot();
    if (!root) return [];
    const out: string[] = [];
    for (const el of Array.from(root.querySelectorAll("[data-lst-part]"))) {
      const name = el.getAttribute("data-lst-part") ?? "";
      if (!PART_NAME.test(name) && !LAYER_PART.test(name)) continue;
      if (undrawn(el)) continue;
      const b = boxOf(el);
      if (b.width <= 0 && b.height <= 0) continue;
      if (b.right >= r.left && b.left <= r.right && b.bottom >= r.top && b.top <= r.bottom) out.push(name);
      if (out.length >= 64) break;
    }
    return out;
  };
  const reportBox = (r: { left: number; top: number; right: number; bottom: number }, add: boolean) => {
    post({ type: "edit-hit", how: "marquee", seq: ++seq, slide: slideIndex(), rect: { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }, vw: vw(), vh: vh(), parts: partsIn(r), mods: { ...NO_MODS, shift: add } });
  };
  const endMarquee = (cancel: boolean) => {
    const m = marquee;
    marquee = null;
    showMarquee();
    if (!m) return;
    swallowUntil = Date.now() + 400;
    if (!cancel) reportBox(marqueeRect(m), m.add);
  };
  /** Nothing of the slide under a press: no part, block, chart or text there. */
  const emptyAt = (x: number, y: number, el: Element): boolean => !sizedAround(el) && !blockAround(el) && !partAround(el) && !textNear(x, y);

  /** After a drag the browser's click is not a click on the slide. */
  let swallowUntil = 0;
  const endGesture = (cancel: boolean) => {
    const g = gesture;
    gesture = null;
    if (!g) return;
    // Where the part shows now, so the editor's bar comes back beside it.
    post({ type: "edit-drag", phase: "end", rect: rectOf(boxOf((g.scaleSize ? g.sizeEl : g.moveEl))), vw: vw(), vh: vh(), ...(!cancel && g.capped ? { capped: true } : {}) });
    swallowUntil = Date.now() + 400;
    if (cancel) {
      showDrop(null);
      endLine.style.display = "none";
      restore(g.saved);
      showGuides(null, null);
      showGaps();
      showLabel(null);
      draw();
    } else send(g);
  };

  window.addEventListener(
    "pointerdown",
    (e) => {
      if (!on || !layoutOn || e.button !== 0 || !e.isTrusted) return;
      // The arrow keys go to the page after a click on the slide (they nudge).
      if (!document.hasFocus()) window.focus();
      if (placing) {
        // Where the new item goes: a click, or a drag that draws it.
        e.stopImmediatePropagation();
        e.preventDefault();
        if (session) finish(session);
        placeDraw = { pointer: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY };
        try {
          document.documentElement.setPointerCapture(e.pointerId);
        } catch {
          // a pointer that went away
        }
        return;
      }
      const t = e.target instanceof Element ? e.target : null;
      const h = t?.closest("[data-lst-handle]");
      if (h && layer.contains(h)) {
        e.stopImmediatePropagation();
        e.preventDefault();
        const c = h.getAttribute("data-lst-handle")!;
        const g = beginGesture(c === "start" || c === "end" ? "end" : "resize", c, e);
        if (!g) return;
        gesture = g;
        // The editor's bars over the slide let the pointer through while it drags.
        post({ type: "edit-drag", phase: "start" });
        try {
          h.setPointerCapture(e.pointerId);
        } catch {
          // a pointer that went away
        }
        return;
      }
      press = t && !inSession(t) && !smallTouch() && !inflightLayout ? { x: e.clientX, y: e.clientY, pointer: e.pointerId, el: t } : null;
    },
    true,
  );
  window.addEventListener(
    "pointermove",
    (e) => {
      if (!on) return;
      const pd = placeDraw;
      if (pd && e.pointerId === pd.pointer) {
        e.stopImmediatePropagation();
        pd.x = e.clientX;
        pd.y = e.clientY;
        showPlaceDraw();
        return;
      }
      const gd = groupDrag;
      if (gd && e.pointerId === gd.pointer) {
        e.stopImmediatePropagation();
        if (e.buttons === 0) return endGroupDrag(false);
        trackGroup(e);
        return;
      }
      const mq = marquee;
      if (mq && e.pointerId === mq.pointer) {
        e.stopImmediatePropagation();
        if (e.buttons === 0) return endMarquee(false);
        mq.x = e.clientX;
        mq.y = e.clientY;
        showMarquee();
        return;
      }
      const g = gesture;
      if (g && e.pointerId === g.pointer) {
        e.stopImmediatePropagation();
        // The button came up outside the page: the drag ends there.
        if (e.buttons === 0) return endGesture(false);
        track(g, e);
        return;
      }
      const p = press;
      if (!p || e.pointerId !== p.pointer || Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_START) return;
      press = null;
      // On one of several selected parts: all of them move together.
      if (group && !inSession(p.el)) {
        const els = groupEls();
        const on1 = els.some((g) => g === p.el || g.contains(p.el)) || inGroup(partUnder(p.x, p.y, p.el));
        if (on1) {
          if (!beginGroupDrag(e.pointerId, p.x, p.y)) return;
          post({ type: "edit-drag", phase: "start" });
          try {
            document.documentElement.setPointerCapture(e.pointerId);
          } catch {
            // a pointer that went away
          }
          e.stopImmediatePropagation();
          trackGroup(e);
          return;
        }
      }
      // What a press-and-drag moves: the picked chart (when it may move), also from
      // anywhere inside the frame drawn around it (the part that holds it), else the
      // block under the press, selected first.
      // An item behind the layout's content is pressed through the content's empty places.
      const li = layerItemAround(p.el) ?? (!blockAround(p.el) && !partAround(p.el) && !sizedAround(p.el) && !onPickedFrame(p.el) ? itemBehindAt(p.x, p.y) : null);
      const sz = li ? null : onPickedFrame(p.el) ? sized!.el : sizedAround(p.el);
      if (li) {
        if (session) finish(session);
        if (session) return;
        if (part?.el !== li) selectPart(li);
      } else if (sz) {
        if (sized?.el !== sz || !sized.allow?.move) return;
      } else {
        const b = blockAround(p.el);
        const pe = b ? null : partAround(p.el);
        if (!b && !pe) {
          // From empty slide: a box that selects the parts it touches.
          if (!emptyAt(p.x, p.y, p.el) || !leaveText()) return;
          marquee = { pointer: e.pointerId, x0: p.x, y0: p.y, x: e.clientX, y: e.clientY, add: e.shiftKey };
          try {
            document.documentElement.setPointerCapture(e.pointerId);
          } catch {
            // a pointer that went away
          }
          e.stopImmediatePropagation();
          showMarquee();
          return;
        }
        if (session) finish(session);
        if (session) return;
        if (b && block?.el !== b.el) selectBlock(b);
        if (pe && part?.el !== pe) selectPart(pe);
      }
      const ng = beginGesture("move", "", { clientX: p.x, clientY: p.y, pointerId: e.pointerId });
      if (!ng) return;
      gesture = ng;
      post({ type: "edit-drag", phase: "start" });
      try {
        document.documentElement.setPointerCapture(e.pointerId);
      } catch {
        // a pointer that went away
      }
      e.stopImmediatePropagation();
      track(ng, e);
    },
    true,
  );
  window.addEventListener(
    "pointerup",
    (e) => {
      press = null;
      if (on && placeDraw && e.pointerId === placeDraw.pointer) {
        e.stopImmediatePropagation();
        e.preventDefault();
        placeDraw.x = e.clientX;
        placeDraw.y = e.clientY;
        return endPlaceDraw();
      }
      if (on && groupDrag && e.pointerId === groupDrag.pointer) {
        e.stopImmediatePropagation();
        e.preventDefault();
        trackGroup(e);
        return endGroupDrag(false);
      }
      if (on && marquee && e.pointerId === marquee.pointer) {
        e.stopImmediatePropagation();
        e.preventDefault();
        marquee.x = e.clientX;
        marquee.y = e.clientY;
        return endMarquee(false);
      }
      const g = gesture;
      if (!on || !g || e.pointerId !== g.pointer) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      track(g, e);
      endGesture(false);
    },
    true,
  );
  window.addEventListener(
    "pointercancel",
    (e) => {
      press = null;
      if (placeDraw && e.pointerId === placeDraw.pointer) {
        placeDraw = null;
        showPlaceDraw();
      }
      if (groupDrag && e.pointerId === groupDrag.pointer) endGroupDrag(true);
      if (marquee && e.pointerId === marquee.pointer) endMarquee(true);
      if (gesture && e.pointerId === gesture.pointer) endGesture(true);
    },
    true,
  );

  // ---- a session: one element being edited ----

  /** What the person typed as the source should get it: a browser puts no-break
   *  spaces into edited text to keep typed spaces visible. */
  const typed = (t: Tracked) => (t.nbsp ? t.latest : t.latest.replace(/\u00a0/g, " "));
  const sameText = (t: Tracked, a: string, b: string) => (t.nbsp ? a === b : a.replace(/\u00a0/g, " ") === b.replace(/\u00a0/g, " "));
  const changed = (s: Session) => s.tracked.filter((t) => typed(t) !== t.original);
  const targetOf = (t: Tracked) =>
    t.entry ? { kind: "stamp", file: t.entry.file, from: t.entry.from, to: t.entry.to, exact: t.entry.exact, original: t.original } : { kind: "literal", original: t.original, nth: t.nth ?? 0, of: t.of ?? 1 };

  const sendCommit = (s: Session, list: Tracked[], sel?: Record<string, unknown>, endAfter = false, key?: { key: string; at: number }) => {
    if (s.timer) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    const sent = new Map<Tracked, string>();
    // A layout's text goes as one change: all of it, as it was and as it is now.
    const each = s.kind === "rich" ? s.tracked : list;
    for (const t of each) sent.set(t, typed(t));
    const id = ++seq;
    const entries = new Map<Tracked, Entry | null>(s.tracked.map((t) => [t, t.entry]));
    s.inflight = { seq: id, sent, entries, endAfter, span: s.span, ...(key ? { list: KEY_CODE[key.key as ListKey] ?? "\n" } : {}), ...(sel ? { snap: true } : {}) };
    // What is typed from here on is replaced since the text this save sends.
    const span = s.span;
    s.span = null;
    const base = s.tracked.map((t) => t.original).join("");
    // The stretch the person replaced, as the browser said: the editor gives the typed
    // characters the marks of what they replaced (or of the character before them).
    const range = span && span !== "unknown" && span.p <= base.length - span.s ? { from: span.p, to: base.length - span.s } : null;
    const changes =
      s.kind === "rich"
        ? [{ target: { kind: "rich", original: base, nth: s.nth ?? 0, of: s.of ?? 1, ...(s.part ? { part: s.part } : {}) }, now: s.tracked.map(typed).join(""), ...(range ? { range } : {}) }]
        : list.map((t) => ({ target: targetOf(t), now: typed(t) }));
    post({ type: "edit-text", phase: "save", seq: id, session: s.id, slide: slideIndex(), commit: { changes, ...(key ? { list: key } : {}) }, ...(sel ? { sel } : {}) });
    postState(s);
  };
  /** A list key as the key a wait keeps for it (KEPT's codes): pressed again with that. */
  const KEY_CODE: Record<ListKey, string> = { split: "\n", join: "\b", joinNext: "\x7f", indent: "\t", outdent: "\ue000", up: "\ue001", down: "\ue002" };
  /** Where a tracked text starts in its layout text, as typed now. */
  const offsetIn = (s: Session, t: Tracked): number => {
    let n = 0;
    for (const x of s.tracked) {
      if (x === t) return n;
      n += typed(x).length;
    }
    return n;
  };

  /** Another editor's text for the session's text, as the slide shows it. */
  const theirsOf = (s: Session) => s.tracked.map((t) => t.theirs ?? t.original).join("");
  /** Tell the editor that another editor changed the text while the person had unsaved
   *  typing: their text and the person's, so it can offer the choice. */
  const postChanged = (s: Session) =>
    post({ type: "edit-text", phase: "miss", slide: slideIndex(), rect: rectOf(s.root.getBoundingClientRect()), vw: vw(), vh: vh(), why: "changed", session: s.id, theirs: theirsOf(s).slice(0, 4000), text: s.tracked.map((t) => t.latest).join("").slice(0, 4000) });

  const commit = (s: Session, endAfter = false) => {
    if (s.inflight) {
      s.endAfter = s.endAfter || endAfter;
      return;
    }
    if (s.blocked === "broken") return;
    const list = changed(s);
    if (list.length === 0) {
      if (endAfter) end(s);
      return;
    }
    sendCommit(s, list, undefined, endAfter);
  };

  const schedule = (s: Session) => {
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      s.timer = null;
      // Not while an input method is composing: the slide drawn anew under it would
      // end the composition. Its end schedules the save.
      if (session === s && !s.blocked && !composing) commit(s);
      // Another editor's change waits for the person: the editor gets the text as it
      // is now, for them to copy.
      else if (session === s && s.blocked === "changed") postChanged(s);
    }, 300);
  };

  /** The slide showed the last mark (or it took too long): a mark asked for meanwhile goes. */
  const settle = (s: Session) => {
    if (s.rebuild) clearTimeout(s.rebuild);
    s.rebuild = null;
    // What was typed while the mark was on its way goes in after it.
    if (session === s) releaseTyping();
    // The marks and sizes as the slide shows them now: a size step can change only an
    // element's style, which moves no selection and so reports nothing by itself.
    if (session === s) report();
    const q = s.queued;
    s.queued = null;
    s.queuedKeep = null;
    if (q && session === s) q();
  };
  const end = (s: Session) => {
    shapeBefore = null;
    stopStale(s);
    s.key = null;
    for (const t of s.tracked) if (ours.has(t.node)) leftOver.add(t.node);
    if (leftOver.size) sweep();
    if (s.timer) clearTimeout(s.timer);
    if (s.rebuild) clearTimeout(s.rebuild);
    s.rebuild = null;
    s.root.removeAttribute("contenteditable");
    s.root.removeAttribute("data-lst-editing");
    if (session === s) session = null;
    markPlaceholders();
    // The words selected in it do not stay highlighted in a text no longer edited.
    try {
      const sel = getSelection();
      if (sel && sel.rangeCount > 0 && sel.anchorNode && (s.root.contains(sel.anchorNode) || !sel.anchorNode.isConnected)) sel.removeAllRanges();
    } catch {
      // nothing selected
    }
    lastSel = null;
    caretMemo = null;
    restoreLater = false;
    post({ type: "edit-text", phase: "end", session: s.id });
    // A text the editor asked to open waited for this one to be saved.
    if (want) setTimeout(tryWant, 0);
  };

  /** Stop editing: save what is there first; a text that cannot be saved keeps
   *  the session open (the editor says why). */
  const finish = (s: Session) => {
    // Typing the page could not follow: the text goes back to what was saved, and the
    // edit ends, so the person is never held in a text that cannot be saved.
    if (s.blocked === "broken" && s.revert && s.root.isConnected && !s.inflight) {
      for (const [el, kids] of s.revert) if (el.nodeType === Node.ELEMENT_NODE) (el as Element).replaceChildren(...kids);
      for (const t of s.tracked) if (t.node.data !== t.original) t.node.data = t.original;
      return end(s);
    }
    // (A key waiting to be pressed again is let go with the text.)
    s.key = null;
    s.keyInside = false;
    if (changed(s).length === 0 && !s.inflight) return end(s);
    if (s.blocked === "changed") return postChanged(s);
    // Behind its file: saved and ended once the slide caught up; the line says so if it
    // does not in a moment.
    if (s.blocked === "stale") {
      s.endAfter = true;
      if (s.stale?.told) missLine(s, "unsaved");
      return;
    }
    // Each hold says its own reason: typing across formatting, or a refused save.
    if (s.blocked) return missLine(s, s.blocked === "broken" ? "mixed" : "unsaved");
    commit(s, true);
  };

  const placeCaret = (node: Text, offset: number) => {
    try {
      const sel = getSelection();
      if (!sel) return;
      const r = document.createRange();
      r.setStart(node, Math.min(offset, node.data.length));
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    } catch {
      // a node that went away
    }
  };

  /** Note where the selection is in the session's text (nothing when it is not in
   *  a text of the source, e.g. in inline code: the last place stays). */
  const remember = (s: Session) => {
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const anchor = s.tracked.find((t) => t.node === sel.anchorNode);
    const focus = s.tracked.find((t) => t.node === sel.focusNode);
    if (!anchor || !focus) return;
    const active = document.activeElement;
    const a = charsBefore(s.root, sel.anchorNode!, sel.anchorOffset);
    const f = charsBefore(s.root, sel.focusNode!, sel.focusOffset);
    // The page's body holding the focus (the slide redrew the text, or the page just got
    // the focus back) does not mean the person went elsewhere: that keeps what was known.
    const focused = !active || active === document.body ? (caretMemo?.focused ?? true) : s.root.contains(active);
    caretMemo = { anchor: { t: anchor, offset: sel.anchorOffset }, focus: { t: focus, offset: sel.focusOffset }, focused, chars: a !== null && f !== null ? { a, f } : null };
  };
  /** Put the selection back where it was noted, when the slide moved it. */
  const restoreCaret = (s: Session) => {
    const m = caretMemo;
    if (!m || !m.focused || !s.tracked.includes(m.anchor.t) || !s.tracked.includes(m.focus.t)) return;
    const a = m.anchor.t.node;
    const f = m.focus.t.node;
    if (!a.isConnected || !f.isConnected || !s.root.contains(a) || !s.root.contains(f)) return;
    const sel = getSelection();
    if (!sel) return;
    // Setting the selection in an editable text focuses the page: not while the
    // person is somewhere else (the editor's prompt, another window).
    if (!document.hasFocus()) {
      restoreLater = true;
      return;
    }
    restoreLater = false;
    const ao = Math.min(m.anchor.offset, a.data.length);
    const fo = Math.min(m.focus.offset, f.data.length);
    // A root the slide replaced took the focus with it (the page's body has it now):
    // the new one takes it. Focus the person moved elsewhere stays there.
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) s.root.focus({ preventScroll: true });
    else if (!s.root.contains(active)) return;
    if (sel.rangeCount > 0 && sel.anchorNode === a && sel.anchorOffset === ao && sel.focusNode === f && sel.focusOffset === fo) return;
    try {
      sel.setBaseAndExtent(a, ao, f, fo);
    } catch {
      // a node that went away
    }
  };
  /** The caret's place in a root's text, when the caret is in it. */
  const caretInRoot = (root: Element): number | null => {
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !root.contains(sel.anchorNode)) return null;
    try {
      const r = document.createRange();
      r.setStart(root, 0);
      r.setEnd(sel.anchorNode, sel.anchorOffset);
      return r.toString().length;
    } catch {
      return null;
    }
  };

  const makeEditable = (root: HTMLElement) => {
    root.setAttribute("contenteditable", "plaintext-only");
    if (root.getAttribute("contenteditable") !== "plaintext-only" || root.contentEditable !== "plaintext-only") root.setAttribute("contenteditable", "true");
    root.setAttribute("data-lst-editing", "");
    markPlaceholders();
  };
  /** The text in a root that is not the source's, and whether the root is one text node. */
  const shapeOf = (root: HTMLElement, tracked: Tracked[]): { single: boolean; others: Map<Text, string> } => {
    const single = tracked.length === 1 && root.childNodes.length === 1 && root.firstChild === tracked[0]!.node;
    const others = new Map<Text, string>();
    const known = new Set<Node>(tracked.map((t) => t.node));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) if (!known.has(n)) others.set(n, n.data);
    return { single, others };
  };
  /** The elements of the slide a session's root is found among again (same kind, same text). */
  const peersOf = (root: HTMLElement, kind: Session["kind"], text: string): HTMLElement[] => {
    const deck = deckRoot();
    if (!deck) return [];
    const sel = kind === "rich" ? "[data-lst-rich]" : kind === "stamp" ? "[data-lst-t]" : root.tagName.toLowerCase();
    return (Array.from(deck.querySelectorAll(sel)) as HTMLElement[]).filter((e) => (e.textContent ?? "") === text).slice(0, 200);
  };

  const start = (b: NonNullable<typeof pendingBegin>, marks: boolean, list?: ListText) => {
    const root = b.owner;
    // What was typed after a list key, for the text it opened.
    const waited = listWait?.typed ?? "";
    const leave = !!listWait?.leave;
    listWait = null;
    if (!root.isConnected) return;
    makeEditable(root);
    shapeBefore = null;
    composing = false;
    const { single, others } = shapeOf(root, b.tracked);
    const shown = root.textContent ?? "";
    const part = b.kind === "rich" ? partNameOf(root) : undefined;
    session = { id: b.seq, kind: b.kind, nth: b.nth, of: b.of, root, tracked: b.tracked, marks, timer: null, inflight: null, span: null, blocked: null, queued: null, queuedKeep: null, endAfter: false, rebuild: null, single, others, shown, peer: Math.max(0, peersOf(root, b.kind, shown).indexOf(root)), slide: slideIndex(), ...(list ? { list } : {}), ...(part ? { part } : {}) };
    // The slide drew another editor's words in the text while the editor was asked: the
    // text is theirs now, and the caret or the selected words follow them.
    settleTexts(session, "decide");
    root.focus({ preventScroll: true });
    const { a, f } = keys.opened({ range: b.range, shown: b.shown ?? shown }, shown, keys.follow);
    const pa = pointAt(root, a, a < f);
    const pf = pointAt(root, f, false);
    if (pa && pf && (a !== f || pa.node !== b.caret.node || pa.offset !== b.caret.offset)) {
      try {
        getSelection()?.setBaseAndExtent(pa.node, pa.offset, pf.node, pf.offset);
      } catch {
        placeCaret(b.caret.node, b.caret.offset);
      }
    } else placeCaret(b.caret.node, b.caret.offset);
    remember(session);
    // Letters typed while the editor was asked (one started the edit): typed now, in
    // order, with an Enter or Backspace among them doing what it does in a bullet.
    if (b.typed || waited) replay(session, b.typed + waited);
    // Esc pressed during the wait: the text ends once what was typed is in it.
    if (leave && session) {
      // (Typing a list key among them waits again: that wait ends the text it opens.)
      const again = listWait as { leave?: boolean } | null;
      if (again) again.leave = true;
      else finish(session);
    }
    report();
  };

  /** Where the caret is in the session's text (characters as shown): the selection's
   *  start and end, and whether it is a caret. */
  const caretChars = (s: Session): { a: number; b: number; collapsed: boolean } | null => {
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode || !s.root.contains(sel.anchorNode) || !s.root.contains(sel.focusNode)) {
      const c = caretMemo?.chars;
      return c ? { a: Math.min(c.a, c.f), b: Math.max(c.a, c.f), collapsed: c.a === c.f } : null;
    }
    const x = charsBefore(s.root, sel.anchorNode, sel.anchorOffset);
    const y = charsBefore(s.root, sel.focusNode, sel.focusOffset);
    return x === null || y === null ? null : { a: Math.min(x, y), b: Math.max(x, y), collapsed: x === y };
  };

  /** The text holds nothing but spaces (an empty bullet, which may hold a selected
   *  no-break space to type over): Backspace takes the bullet out, whatever is selected. */
  const blankNow = (s: Session): boolean => !/[^\s\u00a0]/.test(s.tracked.map(typed).join(""));
  /** The keys a wait keeps besides characters (after a list key, until the text it
   *  selects opens; while a mark lands), one character each in what is kept: the keys
   *  the page sends with a bullet's text. Each is pressed again, in order, once the text
   *  opens, so none is dropped in the slide's rebuild. More rows go here, with what
   *  the key does in LIST_PRESS. */
  const KEPT: ReadonlyArray<{ key: string; shift?: boolean; code: string; move?: true }> = [
    { key: "Enter", shift: false, code: "\n" },
    { key: "Backspace", code: "\b" },
    { key: "Delete", shift: false, code: "\x7f" },
    { key: "Tab", shift: false, code: "\t" },
    { key: "Tab", shift: true, code: "\ue000" },
    { key: "ArrowUp", shift: false, code: "\ue001", move: true },
    { key: "ArrowDown", shift: false, code: "\ue002", move: true },
    { key: "Home", shift: false, code: "\ue003", move: true },
    { key: "End", shift: false, code: "\ue004", move: true },
  ];
  const KEPT_KEY = /[\n\b\t\x7f\ue000-\ue0ff]/;
  /** The texts that take each list key: a bullet's text (and an MDX item under another
   *  one) splits, joins and goes under the one above; a second line (and that MDX
   *  item) comes back out; every list text moves the caret on with Up and Down. */
  const joins = (s: Session) => s.list === "item" || s.list === "nested";
  const outdents = (s: Session) => s.list === "detail" || s.list === "nested";
  /** What a kept key does in the text that opens: the list key it sends, if it sends one there. */
  const LIST_PRESS: Record<string, (s: Session, c: { a: number; b: number; collapsed: boolean }) => { key: ListKey; at: number } | null> = {
    "\n": (_s, c) => ({ key: "split", at: c.b }),
    "\b": (s, c) => (((c.collapsed && c.a === 0) || blankNow(s)) && joins(s) ? { key: "join", at: 0 } : null),
    "\x7f": (s, c) => (c.collapsed && c.a === textLength(s) && joins(s) ? { key: "joinNext", at: c.a } : null),
    "\t": (s, c) => (joins(s) ? { key: "indent", at: c.a } : null),
    "\ue000": (s, c) => (outdents(s) ? { key: "outdent", at: c.a } : null),
    "\ue001": (s, c) => (c.collapsed && atLineEdge(s, "up") ? { key: "up", at: c.a } : null),
    "\ue002": (s, c) => (c.collapsed && atLineEdge(s, "down") ? { key: "down", at: c.a } : null),
  };
  /** The text being edited, as typed, in characters. */
  const textLength = (s: Session): number => s.tracked.reduce((n, t) => n + typed(t).length, 0);
  /** The caret is on the text's first line (up) or its last (down), as it shows: the
   *  browser would not move it out of the text, Up and Down go on to the next text. */
  const atLineEdge = (s: Session, dir: "up" | "down"): boolean => {
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0 || !s.root.contains(sel.focusNode)) return false;
    const c = caretChars(s);
    if (c && c.collapsed && c.a === (dir === "up" ? 0 : textLength(s))) return true;
    const caret = sel.getRangeAt(0).cloneRange();
    caret.collapse(dir === "up");
    const at = Array.from(caret.getClientRects()).find((r) => r.height > 0) ?? caret.getBoundingClientRect();
    const all = document.createRange();
    all.selectNodeContents(s.root);
    const lines = Array.from(all.getClientRects()).filter((r) => r.height > 0 && r.width > 0);
    if (!lines.length || at.height === 0) return true;
    const mid = (at.top + at.bottom) / 2;
    return dir === "up" ? mid < Math.min(...lines.map((r) => r.bottom)) : mid > Math.max(...lines.map((r) => r.top));
  };
  /** Keep a key in a wait (true: kept, the browser does nothing with it). A Backspace
   *  takes back the last character kept, else it is kept as a key. `moves`: the keys
   *  that only move the caret (Up and Down) are kept too, for the text a list key
   *  opens; while a mark lands they move the caret as they always do. */
  const keepKey = (w: { typed: string }, e: KeyboardEvent, moves = true): boolean => {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const row = KEPT.find((k) => k.key === e.key && (k.shift === undefined || k.shift === e.shiftKey) && (moves || !k.move));
    if (!row && e.key !== " " && !startsTyping(e)) return false;
    e.preventDefault();
    if (e.key === "Backspace") w.typed = w.typed && !KEPT_KEY.test(w.typed.slice(-1)) ? Array.from(w.typed).slice(0, -1).join("") : w.typed + "\b";
    else w.typed += row ? row.code : e.key;
    return true;
  };
  /** A list key in a bullet's text: sent with the text as one change (after a change
   *  still on its way), the keys typed after it kept for the text that opens next. */
  const listKey = (s: Session, key: ListKey, at: number, rest = ""): boolean => {
    // Not while another editor's change waits for the person: the key would save over it.
    if (!s.list || s.blocked === "broken" || s.blocked === "changed" || s.kind === "literal") return false;
    s.keyInside = false;
    // Behind its file (a save was refused for a change the slide has not shown yet): the
    // key waits with the text, pressed once the page caught up.
    if (s.blocked === "stale" && !s.inflight) {
      s.key = KEY_CODE[key];
      listWait = { typed: rest, until: Infinity };
      postState(s);
      return true;
    }
    listWait = { typed: rest, until: Date.now() + 6000 };
    const go = () => {
      if (session !== s) return;
      sendCommit(s, s.tracked, undefined, false, { key, at });
    };
    if (s.inflight) {
      // (A mark asked for before it is answered: the key goes instead.)
      if (s.queuedKeep !== null) skip(s, s.queuedKeep, "selection");
      s.queued = go;
      s.queuedKeep = null;
    } else go();
    return true;
  };
  /** The keys a wait kept (after a list key, or while a mark lands), typed into the
   *  text that opens: characters as typed, a kept key as it does there (a list key is
   *  sent with the text, the rest kept again for the text it opens). */
  const replay = (s: Session, seq: string) => {
    const k = seq.search(KEPT_KEY);
    const text = k < 0 ? seq : seq.slice(0, k);
    if (text) typeIn(s, text);
    if (k < 0) return;
    const rest = seq.slice(k + 1);
    const c = caretChars(s);
    const press = c ? LIST_PRESS[seq[k]!]?.(s, c) : undefined;
    if (press && listKey(s, press.key, press.at, rest)) return;
    // Up or Down inside the text, Home or End: the caret moves as the key would have.
    const move = { "\ue001": ["backward", "line"], "\ue002": ["forward", "line"], "\ue003": ["backward", "lineboundary"], "\ue004": ["forward", "lineboundary"] }[seq[k]!];
    if (move) (getSelection() as (Selection & { modify?: (a: string, d: string, g: string) => void }) | null)?.modify?.("move", move[0]!, move[1]!);
    replay(s, rest);
  };

  /** Type text at the caret of the session, as the person would. */
  const typeIn = (s: Session, text: string) => {
    const sel = getSelection();
    const t = sel && sel.rangeCount > 0 ? s.tracked.find((x) => x.node === sel.anchorNode) : undefined;
    if (!sel || !t) return;
    const at = Math.min(sel.anchorOffset, sel.focusOffset);
    const to = sel.anchorNode === sel.focusNode ? Math.max(sel.anchorOffset, sel.focusOffset) : at;
    if (s.kind === "rich") {
      const len = s.tracked.reduce((n, x) => n + x.latest.length, 0);
      const from = offsetIn(s, t);
      s.span = joinSpan(s.span, { p: from + at, s: len - (from + to) });
    }
    t.node.replaceData(at, to - at, text);
    placeCaret(t.node, at + text.length);
    if (!readTyped(s)) return;
    remember(s);
    schedule(s);
  };

  /** Ask the editor whether a text can be changed (it answers edit-select), with where
   *  its caret or selection goes once it can. */
  const ask = (what: Exclude<ReturnType<typeof editable>, { miss: unknown }>, caret: { node: Text; offset: number }, range: Chars, typed = "", shown?: string) => {
    const id = ++seq;
    pendingBegin = { seq: id, owner: what.owner, tracked: what.tracked, kind: what.kind, nth: what.nth, of: what.of, caret, range, typed, shown: shown ?? what.owner.textContent ?? "" };
    post({ type: "edit-hit", how: "pick", seq: id, slide: slideIndex(), what: { kind: "text", target: what.target }, rect: rectOf(what.owner.getBoundingClientRect()), vw: vw(), vh: vh(), mods });
  };
  const missAt = (el: Element | null, why: string) => {
    const r = el?.getBoundingClientRect();
    if (r) post({ type: "edit-text", phase: "miss", slide: slideIndex(), rect: rectOf(r), vw: vw(), vh: vh(), why });
  };
  /** Edit the text clicked: the caret where it landed, the word under it, or all of it.
   *  (Asked again after a refusal: the characters, in the text `shown` they were taken in.) */
  const begin = (hit: { node: Text; offset: number }, how: "caret" | "word" | "all" | Chars = "caret", again?: { shown: string; typed: string }) => {
    const what = editable(hit.node);
    if ("miss" in what) return missAt(hit.node.parentElement, what.miss);
    const at = charsBefore(what.owner, hit.node, hit.offset) ?? 0;
    const text = what.owner.textContent ?? "";
    const w = how === "word" ? keys.word(text, at) : null;
    const range = typeof how === "object" ? how : how === "all" ? { a: 0, f: text.length } : w ? { a: w.from, f: w.to } : { a: at, f: at };
    ask(what, hit, range, again?.typed ?? "", again?.shown);
  };
  /** Edit an object's own text from the keyboard or for the editor: the caret at its
   *  end (with what was typed), or the characters the editor names. */
  const beginRoot = (root: HTMLElement, range: Chars | "end", typed = "") => {
    const what = editableRoot(root);
    if ("miss" in what) return missAt(root, what.miss);
    const len = (root.textContent ?? "").length;
    const r = range === "end" ? { a: len, f: len } : { a: Math.min(range.a, len), f: Math.min(range.f, len) };
    const p = pointAt(root, r.a, false);
    if (!p) return;
    ask(what, p, r, typed);
  };

  // ---- re-renders under a session ----

  /** Find a tracked node again after the slide replaced it: by its stamp's start
   *  in the same file, or by its text. */
  const relocate = (s: Session, t: Tracked): boolean => {
    const root = deckRoot();
    if (!root) return false;
    if (t.entry) {
      for (const el of Array.from(root.querySelectorAll("[data-lst-t]"))) {
        const stamp = parseStamp(el.getAttribute("data-lst-t"));
        if (!stamp || stamp.file !== t.entry.file) continue;
        const kids = textChildren(el);
        for (let i = 0; i < stamp.entries.length; i++) {
          const e = stamp.entries[i];
          const n = kids[i];
          if (e && n && (e.from === t.entry.from || n.data === t.original) && (n.data === t.original || n.data === t.latest)) {
            t.node = n;
            t.owner = el;
            t.index = i;
            t.entry = e;
            return true;
          }
        }
      }
      return false;
    }
    if (s.kind === "rich") {
      // The layout's text drawn anew: found again by what it shows, its text nodes in order.
      const now = s.tracked.map((x) => x.latest).join("");
      const was = s.tracked.map((x) => x.original).join("");
      let roots = equalRich(now);
      if (roots.length === 0 && was !== now) roots = equalRich(was);
      const r = roots.length === (s.of ?? 1) ? roots[s.nth ?? 0] : roots.length === 1 ? roots[0] : undefined;
      const texts = r ? textsIn(r) : [];
      if (!r || texts.length !== s.tracked.length) return false;
      s.tracked.forEach((x, i) => {
        x.node = texts[i]!;
        x.owner = texts[i]!.parentElement!;
      });
      return true;
    }
    const leaves = equalLeaves(t.original);
    const again = leaves.length === (t.of ?? 1) ? leaves[t.nth ?? 0] : leaves.length === 1 ? leaves[0] : undefined;
    if (!again) return false;
    t.node = again;
    t.owner = again.parentElement!;
    return true;
  };

  /** The slide drew the text being edited with other elements or nodes (a mark the
   *  editor saved wraps words in a new element), or took its element away. */
  const structureChanged = (s: Session): boolean => {
    if (!s.root.isConnected) return true;
    if (s.tracked.some((t) => !t.node.isConnected || !s.root.contains(t.node))) return true;
    const known = new Set<Node>([...s.tracked.map((t) => t.node), ...s.others.keys()]);
    const walker = document.createTreeWalker(s.root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) if (!known.has(n) && n.data.length > 0) return true;
    return false;
  };
  /** Read the text being edited again from its element (found again by its text when
   *  the slide replaced it), with the caret or the selected words where they were. */
  const rederive = (s: Session): boolean => {
    const deck = deckRoot();
    let root: HTMLElement | null = s.root.isConnected && !!deck?.contains(s.root) ? s.root : null;
    if (!root) {
      if (slideIndex() !== s.slide) return false;
      const peers = peersOf(s.root, s.kind, s.shown);
      root = peers[s.peer] ?? (peers.length === 1 ? peers[0]! : null);
    }
    if (!root) return false;
    const what = editableRoot(root);
    if ("miss" in what || what.kind !== s.kind || what.tracked.length === 0) return false;
    const memo = caretMemo;
    // The text as the page showed it, which the caret's characters are in.
    const before = s.tracked.map((t) => t.dom ?? t.latest).join("");
    if (root !== s.root) {
      s.root.removeAttribute("contenteditable");
      s.root.removeAttribute("data-lst-editing");
      s.root = root;
    }
    makeEditable(root);
    s.tracked = what.tracked;
    if (what.nth !== undefined) {
      s.nth = what.nth;
      s.of = what.of;
    }
    const shape = shapeOf(root, s.tracked);
    s.single = shape.single;
    s.others = shape.others;
    s.shown = root.textContent ?? "";
    s.peer = Math.max(0, peersOf(root, s.kind, s.shown).indexOf(root));
    if (s.kind === "rich") s.part = partNameOf(root);
    // The caret and the selected words stay next to the characters they were at: another
    // editor's words put in before them (with the rebuild) move them on.
    if (memo?.chars) placeChars(s, { a: keys.follow(before, s.shown, memo.chars.a), f: keys.follow(before, s.shown, memo.chars.f) }, memo.focused);
    return true;
  };
  /** Put the caret or selection at these characters of the session's text: kept for
   *  the bar and its next mark, and shown in the page (now, or once it has the focus). */
  const placeChars = (s: Session, c: Chars, focused: boolean) => {
    const len = (s.root.textContent ?? "").length;
    const a = Math.min(c.a, len);
    const f = Math.min(c.f, len);
    const lo = Math.min(a, f);
    const hi = Math.max(a, f);
    const start = pointAt(s.root, lo, lo < hi);
    const end = pointAt(s.root, hi, false);
    const ts = start && s.tracked.find((t) => t.node === start.node);
    const te = end && s.tracked.find((t) => t.node === end.node);
    if (!start || !end || !ts || !te) return;
    const back = f < a;
    caretMemo = { anchor: back ? { t: te, offset: end.offset } : { t: ts, offset: start.offset }, focus: back ? { t: ts, offset: start.offset } : { t: te, offset: end.offset }, focused, chars: { a, f } };
    restoreCaret(s);
    measure(s);
    report();
  };

  // The brand's colours, for the editor's swatches. A page often mounts the deck
  // (and its `[data-brand]`) after it loaded, so they are told again once they are
  // there or change: when the deck shows up, and when Edit mode is switched on.
  let toldTones: string | null = null;
  let brandSeen: Element | null = null;
  let brandNamed: string | null = null;
  function announce(first = false): void {
    const brand = document.querySelector("[data-brand]");
    brandSeen = brand;
    brandNamed = brand?.getAttribute("data-brand") ?? null;
    const cs = getComputedStyle(brand ?? document.documentElement);
    // Only the tones the brand sets: one it lacks (a second accent, chart colours) has
    // no swatch, rather than repeating the colour it falls back to.
    const tones: Record<string, string> = {};
    // The closed list of tones (components' TEXT_TONES; this function takes no imports).
    const all = ["text", "muted", "primary", "accent", "accent2", "primary-soft", "accent-soft", "accent2-soft", "primary-deep", "accent-deep", "accent2-deep", "viz-0", "viz-1", "viz-2", "viz-3", "viz-4", "viz-5"];
    for (const t of all) {
      const v = cs.getPropertyValue(`--brand-${t}`).trim();
      if (v) tones[t] = v;
    }
    const key = JSON.stringify(tones);
    if (!first && key === toldTones) return;
    toldTones = key;
    post({ type: "edit-ready", tones });
  }

  // A stylesheet came or changed (a deck's own brand theme is injected as one, maybe
  // after the brand is named): the colours may be others now.
  const isStyle = (n: Node | null) => n?.nodeName === "STYLE" || n?.nodeName === "LINK";
  const stylesChanged = (r: MutationRecord) => isStyle(r.target) || isStyle(r.target.parentNode) || Array.from(r.addedNodes).some(isStyle);

  const unsaved = (s: Session, t: Tracked) => typed(t) !== t.original && s.inflight?.sent.get(t) !== typed(t);

  // ---- the slide's text against the person's: one reconcile on every path ----

  /** A text node as the reconcile takes it (what it keeps, keys.reconcile). */
  const viewOf = (t: Tracked): TextView => ({ base: t.original, mine: t.latest, theirs: t.theirs ?? null, dom: t.dom ?? t.latest, slide: t.slide ?? null, drawn: t.drawn ?? t.original, nbsp: !!t.nbsp });
  const setView = (t: Tracked, v: TextView) => {
    t.original = v.base;
    t.latest = v.mine;
    t.theirs = v.theirs ?? undefined;
    t.dom = v.dom === v.mine ? undefined : v.dom;
    t.slide = v.slide;
    t.drawn = v.drawn;
  };
  type Settled = { kinds: Set<string>; followed: boolean; inside: boolean; wrote: boolean };
  /** Text the page itself put into a node (the person's text back over the slide's): its
   *  record is not the slide drawing. */
  const ownWrites = new WeakMap<Node, string>();
  const writeOwn = (node: Text, v: string) => {
    node.data = v;
    ownWrites.set(node, v);
  };
  /** Decide the slide's text for every text of the session (keys.reconcile), the caret
   *  and the selected words following the other editor's words. Called from every path
   *  that can meet a change from elsewhere: the observer's records, a save's answer
   *  (applied or refused, with a list key or not), the end of a composition, a rebuild.
   *  It compares each node with what the page keeps, so a redraw that came while a
   *  decision had to wait is decided here, whichever records carried it. `wrote`: the
   *  nodes the slide wrote into in the records that brought this call. */
  const settleTexts = (s: Session, mode: ReconcileMode, wrote?: ReadonlySet<Node>): Settled => {
    const out: Settled = { kinds: new Set(), followed: false, inside: false, wrote: false };
    const m = caretMemo;
    for (const t of s.tracked) {
      if (!t.node.isConnected) continue;
      const caret: number[] = [];
      if (m && m.anchor.t === t) caret.push(m.anchor.offset);
      if (m && m.focus.t === t) caret.push(m.focus.offset);
      const r = keys.reconcile({ view: viewOf(t), now: t.node.data, wrote: !!wrote?.has(t.node), mode, sent: s.inflight?.sent.get(t) ?? null, inflight: !!s.inflight, caret }, keys.follow, keys.rebase);
      setView(t, r.view);
      if (r.write !== null) {
        writeOwn(t.node, r.write);
        out.wrote = true;
      }
      let i = 0;
      for (const end of [m?.anchor, m?.focus]) {
        if (!end || end.t !== t) continue;
        if (end.offset !== r.caret[i]) out.followed = true;
        end.offset = r.caret[i]!;
        if (r.inside[i]) out.inside = true;
        i++;
      }
      out.kinds.add(r.kind);
    }
    // Its place in the whole text, for what reads the caret from there (a key while the
    // page has no selection in the text, a rebuild that finds the text again).
    if (m && (out.followed || out.wrote)) {
      const a = m.anchor.t.node.isConnected ? charsBefore(s.root, m.anchor.t.node, m.anchor.offset) : null;
      const f = m.focus.t.node.isConnected ? charsBefore(s.root, m.focus.t.node, m.focus.offset) : null;
      if (a !== null && f !== null) m.chars = { a, f };
    }
    // The caret was where a list key waiting to be pressed again acts.
    if (out.inside && (s.inflight?.list || s.key)) s.keyInside = true;
    return out;
  };
  /** What a decision means for the session: the base moved under what the person
   *  replaced; another editor's text waits for the person. */
  const afterSettle = (s: Session, out: Settled) => {
    if (out.kinds.has("adopt")) s.span = changed(s).length === 0 && !s.inflight ? null : "unknown";
    if (out.kinds.has("rebased")) s.span = "unknown";
    if (out.kinds.has("theirs")) {
      s.blocked = "changed";
      stopStale(s);
      // A key waiting to be pressed again is not: it would act on the person's text,
      // which waits for their choice. The keys typed after it are typed in.
      if (s.key) {
        s.key = null;
        s.keyInside = false;
        releaseWait(s);
      }
      postChanged(s);
    }
  };
  /** What a wait kept after a list key, typed into the session's text (after `first`: the
   *  key itself, pressed again). Esc pressed during the wait ends the text after it (or
   *  the text a key pressed again opens). */
  const releaseWait = (s: Session, first = "") => {
    const w = listWait;
    listWait = null;
    const seq = first + (w?.typed ?? "");
    if (seq) replay(s, seq);
    if (!w?.leave) return;
    const again = listWait as { leave?: boolean } | null;
    if (again) again.leave = true;
    else if (session === s) finish(s);
  };
  /** How long a save refused as behind its file waits quietly for the slide to catch up
   *  before the person is told their typing is not saved yet. */
  const STALE_MS = 3000;
  const stopStale = (s: Session) => {
    if (s.stale?.timer) clearTimeout(s.stale.timer);
    s.stale = undefined;
  };
  /** Tell the editor why the text is not saved, with what was typed. */
  const missLine = (s: Session, why: "unsaved" | "key" | "again" | "mixed") =>
    post({ type: "edit-text", phase: "miss", slide: slideIndex(), rect: rectOf(s.root.getBoundingClientRect()), vw: vw(), vh: vh(), why, ...(why === "unsaved" ? { text: s.tracked.map((t) => t.latest).join("").slice(0, 4000) } : {}) });
  /** The slide did not catch up in time: the person is told, never silence. A key waiting
   *  to be pressed again is let go; what was typed after it goes into the text. */
  const staleLine = (s: Session) => {
    if (session !== s || s.blocked !== "stale" || !s.stale) return;
    s.stale.timer = null;
    s.stale.told = true;
    missLine(s, "unsaved");
    if (s.key) {
      s.key = null;
      s.keyInside = false;
      releaseWait(s);
    }
    postState(s);
  };
  /** A save was refused as behind its file: once the slide shows the change it was
   *  refused for (the reconcile took it, or a fresh stamp came, or the slide shows the
   *  text the editor said the file has), the typing is saved on it and a list key refused
   *  with it is pressed again (or not, keys.refusedKey) at the caret that followed. */
  const caughtUp = (s: Session, out: Settled | null, fresh = false) => {
    const st = s.stale;
    if (session !== s || s.blocked !== "stale" || !st) return;
    const moved = fresh || (!!out && (out.kinds.has("adopt") || out.kinds.has("rebased")));
    const drawn = s.tracked.map((t) => t.drawn ?? t.original).join("").replace(/\u00a0/g, " ");
    const shows = st.text !== null && drawn === st.text.replace(/\u00a0/g, " ");
    // (Saved again once on a text the slide showed already, and refused again: the slide
    // has to move first, or the line says the typing is not saved.)
    if (!moved && (!shows || st.again)) return;
    if (st.timer) clearTimeout(st.timer);
    s.stale = moved ? undefined : { ...st, timer: setTimeout(() => staleLine(s), STALE_MS), again: true };
    s.blocked = null;
    const k = s.key ?? null;
    const inside = !!s.keyInside;
    s.key = null;
    s.keyInside = false;
    if (k) {
      const act = keys.refusedKey(keys.policy, inside);
      if (!act.press && act.why) missLine(s, act.why);
      releaseWait(s, act.press ? k : "");
    }
    if (session !== s || s.inflight) return;
    if (s.endAfter) {
      s.endAfter = false;
      return commit(s, true);
    }
    if (changed(s).length > 0) schedule(s);
  };
  /** Whether the text is saved, for the editor's line: never "saved" while the page holds
   *  text the file does not have. */
  const stateOf = (s: Session): "saved" | "saving" | "held" => {
    const differs = changed(s).length > 0 || s.tracked.some((t) => t.theirs !== undefined) || !!s.key;
    if (s.blocked && differs) return "held";
    return differs || s.inflight || s.timer ? "saving" : "saved";
  };
  const postState = (s: Session) => {
    if (session !== s) return;
    const st = stateOf(s);
    if (st === s.told) return;
    s.told = st;
    post({ type: "edit-text", phase: "state", session: s.id, state: st });
  };
  const onMutations = (records: MutationRecord[]) => {
    // The tree noted before an input is the slide's only until the slide or the page
    // changes it: the next input notes it again (without one, nothing is put back).
    if (!typing && !composing) shapeBefore = null;
    if (leftOver.size) sweep();
    // (Also while its colours are not there yet: its stylesheet can come after it.
    // And when the deck names another brand: its colours are told again.)
    const brand = document.querySelector("[data-brand]");
    if (brand && (brand !== brandSeen || toldTones === "{}" || brand.getAttribute("data-brand") !== brandNamed || records.some(stylesChanged))) announce();
    if (on) revealHidden(true);
    if (on || placeholders.size) markPlaceholders();
    // The slide drew anew: what is locked on it is asked again (once it rests).
    if (on) {
      const root = deckRoot();
      if (root && records.some((r) => root.contains(r.target))) scheduleSurvey();
    }
    // React may reuse an element for the moved block's new place (list items): look
    // for the wanted range on every change, not only once the old one is gone.
    if (on && wantBlock) trySelectBlock();
    else if (block && !block.el.isConnected && !wantBlock) selectBlock(null);
    if (part && !part.el.isConnected && !gesture) {
      // Drawn again by a re-render: the same part, by its name.
      const again = partNamed(part.name);
      if (again) {
        part.el = again;
        again.setAttribute("data-lst-block", "");
      } else selectPart(null);
    }
    if (on && want) tryWant();
    if (on && wantSized) trySized();
    else if (sized && !sized.el.isConnected && !gesture) {
      // Drawn again by a re-render: the same part, found by its size and place.
      const again = sizedLike(sized.target.width, sized.target.height);
      if (again.length === sized.target.of && again[sized.target.nth]) {
        sized.el = again[sized.target.nth]!;
        sized.el.setAttribute("data-lst-sized", "");
      } else unpickSized();
    }
    const s = session;
    if (!s && staleClick && on) {
      const c = staleClick;
      // A layout's text is drawn anew in its element (its words, or its nodes, change);
      // the node clicked may be gone, the element holds the text then.
      const node = c.caret.node.isConnected ? c.caret.node : c.rich && c.owner.isConnected ? textsIn(c.owner)[0] : undefined;
      const redrawn = c.rich
        ? records.some((r) => r.target === c.caret.node || (c.owner.isConnected && c.owner.contains(r.target)))
        : records.some((r) => r.type === "attributes" && r.attributeName === "data-lst-t" && r.target === c.caret.node.parentElement);
      if (Date.now() > c.until || !node) staleClick = null;
      else if (redrawn) {
        staleClick = null;
        // (Its place is in the text it was asked for, which the slide just drew anew,
        // maybe with the other editor's words before it: it follows them once it opens.)
        begin({ node, offset: node === c.caret.node ? Math.min(c.caret.offset, node.length) : 0 }, c.range, { shown: c.shown, typed: c.typed });
      }
      return;
    }
    // (The browser applying the person's input: its own records.)
    if (!s || typing) return;
    // Typing the page could not follow changed the text's nodes: that is not the slide
    // drawing it anew. The text stays as typed until Esc puts it back.
    if (s.blocked === "broken" && s.revert) return;
    /** The nodes the slide wrote into (React sets a text node's whole value). */
    const wrote = new Set<Node>();
    for (const r of records) {
      if (r.type !== "characterData") continue;
      // (The page's own write, the node still as it left it.)
      const own = ownWrites.get(r.target);
      if (own !== undefined && (r.target as Text).data === own) continue;
      wrote.add(r.target);
    }
    for (const n of wrote) ownWrites.delete(n);
    // A list key on its way with this text (the session ends with its answer, or goes on
    // after a refusal), or an input method composing: what the slide drew is decided
    // then. Only the caret follows the other editor's words now, put back before the
    // browser's selectionchange could note the place the slide's write left it at (an
    // input method keeps its own).
    if (composing || s.inflight?.list) {
      if (structureChanged(s)) return;
      const out = settleTexts(s, "keep", wrote);
      if (!composing && (out.followed || s.tracked.some((t) => wrote.has(t.node)))) restoreCaret(s);
      return;
    }
    if (s.kind === "rich" && s.single) adoptOrKeep(s);
    // The slide shows the save sent last: a mark waiting for it goes now. (Not the
    // person's own input, which the browser wrote just before these records.)
    if (s.rebuild && !inputTick && records.some((r) => !s.root.isConnected || s.root.contains(r.target))) setTimeout(() => settle(s), 0);
    // The slide was rebuilt with the text's elements changed (a mark the editor saved
    // wraps words in a new element). With nothing of the person's waiting, the text is
    // read again from its element and the caret or the selected words go back to their
    // characters (followed through the slide's change); with a save still on its way,
    // its answer does that. The slide moved on (another slide, a reload) with nothing
    // left to save: done.
    if (structureChanged(s) && !s.tracked.some((t) => unsaved(s, t))) {
      if (s.inflight) return;
      if (!rederive(s)) end(s);
      else caughtUp(s, null, true);
      if (session === s) postState(s);
      return;
    }
    let stampsMoved = false;
    for (const r of records) if (r.type === "attributes" && r.attributeName === "data-lst-t") stampsMoved = true;
    let rootMoved = false;
    // Did the slide write into the text being edited (React sets a text node's value
    // to the saved text, the same text the page already shows)?
    const touched = records.some((r) => r.type !== "attributes" && (s.root.contains(r.target) || s.tracked.some((t) => t.node === r.target)));
    for (const t of s.tracked) {
      if (t.node.isConnected) continue;
      if (!relocate(s, t)) {
        if (!unsaved(s, t)) continue;
        // The text is gone from the page: say what it was, so it is not lost.
        post({ type: "edit-text", phase: "miss", slide: slideIndex(), rect: rectOf(s.root.getBoundingClientRect()), vw: vw(), vh: vh(), why: "lost", text: t.latest.slice(0, 4000) });
        s.blocked = "broken";
        stopStale(s);
        continue;
      }
      // The node found again is the slide's: what it shows is decided as a write.
      wrote.add(t.node);
      rootMoved = true;
    }
    // A save refused as behind its file waits for the slide: a change that leaves the
    // person's typing alone goes under it.
    const out = settleTexts(s, s.blocked === "stale" ? "rebase" : "decide", wrote);
    afterSettle(s, out);
    if (rootMoved) {
      const owner = s.kind === "rich" ? (s.tracked[0] ? richRootOf(s.tracked[0].node) : null) : (s.tracked[0]?.owner.closest("[data-lst-t]") ?? s.tracked[0]?.owner);
      if (owner instanceof HTMLElement && owner !== s.root) {
        s.root.removeAttribute("contenteditable");
        s.root.removeAttribute("data-lst-editing");
        s.root = owner;
        owner.setAttribute("contenteditable", "plaintext-only");
        owner.setAttribute("data-lst-editing", "");
      }
    }
    // The caret goes back where the person was typing, also when the text is the same.
    if (touched || rootMoved || out.followed || out.wrote) restoreCaret(s);
    // Fresh stamps: the build's offsets are the truth for the text they stamp (also while
    // a save is on its way: they hold every other editor's change before it).
    let fresh = false;
    if (stampsMoved) {
      for (const t of s.tracked) {
        const st = t.node.isConnected ? stampOf(t.node) : null;
        if (!st) continue;
        const e = keys.stampEntry({ entry: t.entry, next: t.next ?? null }, st.entry, t.drawn ?? t.original, t.original, s.inflight?.sent.get(t) ?? null, !!t.nbsp);
        if (e.entry !== t.entry) fresh = true;
        t.entry = e.entry;
        t.next = e.next;
      }
    }
    caughtUp(s, out, fresh && !s.inflight);
    postState(s);
  };
  /** A layout text typed in through a node of the page's own (it was empty): once the
   *  slide draws its own node there, the typing moves onto it. A text the slide emptied
   *  (the saved text is empty, the slide dropped its node) keeps the node it was typed
   *  in, as the page's own. */
  function adoptOrKeep(s: Session): void {
    const t = s.tracked[0];
    if (!t || !s.root.isConnected) return;
    if (!t.node.isConnected) {
      if (textsIn(s.root).some((n) => n.data !== "")) return;
      s.root.appendChild(t.node);
      ours.add(t.node);
      restoreCaret(s);
      return;
    }
    if (!ours.has(t.node) || !s.root.contains(t.node)) return;
    const theirs = textsIn(s.root).filter((n) => n !== t.node);
    if (theirs.length !== 1) return;
    const n = theirs[0]!;
    n.data = t.node.data;
    t.node.remove();
    t.node = n;
    t.owner = n.parentElement!;
    s.single = s.root.childNodes.length === 1;
    restoreCaret(s);
  }
  const observer = new MutationObserver(onMutations);
  // The browser preview applied a change from the editor: the slide shows the save sent
  // last once React has drawn it, so a mark waiting for it goes after the next frame.
  // (The event's name is written out: this function runs in the page as its source.)
  window.addEventListener("lst:preview-applied", () => {
    const s = session;
    if (s?.rebuild) requestAnimationFrame(() => setTimeout(() => s.rebuild && settle(s), 0));
  });
  const observe = () => observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-lst-t", "data-lst-b", "data-lst-i", "data-lst-hidden", "data-lst-kept", "hidden", "data-text-step", "data-brand"] });

  // ---- what cannot be changed by hand: one survey of the slide per render ----
  //
  // In Edit mode, once the slide rests after a render, the page names the parts it shows
  // to the editor, each as a click on it would name it (the chart, the layout's part, the
  // MDX block, the text, as hover finds them), and the editor answers with the locked ones
  // by their place in the list and a key for why. The pointer moving over the slide only
  // looks them up here. A part the editor has not answered for is hovered as before.

  /** The last survey: its seq, slide and parts (in its order), its targets as sent, and
   *  the editor's answer by place. */
  let survey: { seq: number; slide: number; els: Element[]; keys: string[]; sent: string; locks: Map<number, string> } | null = null;
  let surveySeq = 0;
  let surveyTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleSurvey = () => {
    if (!on) return;
    if (surveyTimer) clearTimeout(surveyTimer);
    surveyTimer = setTimeout(sendSurvey, 150);
  };
  /** The elements of the survey with the editor's keys, for hover. */
  const applyLocks = () => {
    const next = new Map<Element, string>();
    const s = survey;
    if (s && on && s.slide === slideIndex()) for (const [i, why] of s.locks) if (s.els[i]) next.set(s.els[i]!, why);
    locked = next;
    refreshHover();
  };
  const clearLocks = () => {
    if (surveyTimer) clearTimeout(surveyTimer);
    surveyTimer = null;
    survey = null;
    locked = new Map();
    showLock(null, null);
  };
  /** The parts of the slide as a click names them, in a fixed order: charts, the
   *  layout's parts, MDX blocks, then the texts no part or block holds. */
  const surveyParts = (root: Element): { els: Element[]; targets: unknown[] } => {
    const els: Element[] = [];
    const targets: unknown[] = [];
    const max = keys.surveyMax;
    const add = (el: Element, what: unknown) => {
      if (els.length >= max || els.includes(el)) return;
      els.push(el);
      targets.push(what);
    };
    if (layoutOn) {
      for (const el of Array.from(root.querySelectorAll("svg[width][height], img[width][height]"))) {
        if (el.parentElement?.closest("svg") || el.closest("[data-lst-layer]")) continue;
        const t = sizedTarget(el);
        if (t) add(el, t);
      }
      for (const el of Array.from(root.querySelectorAll("[data-lst-part]"))) {
        if (partAround(el) === el) add(el, { kind: "part", part: el.getAttribute("data-lst-part") });
      }
    }
    if (blocksOn || layoutOn) {
      for (const el of Array.from(root.querySelectorAll("[data-lst-b],[data-lst-i]"))) {
        const b = blockOf(el);
        if (b) add(el, { ...b.target, tag: tagOf(b) });
      }
    }
    // Texts hover finds as texts: outside a block and a part (those are hovered whole).
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let n = walker.nextNode() as Text | null; n && els.length < max && seen < 4000; n = walker.nextNode() as Text | null, seen++) {
      const p = n.parentElement;
      if (!p || !/[^ \t\n\r]/.test(n.data) || inCode(p) || p.closest("[hidden]") || richRootOf(n)) continue;
      if ((blocksOn || layoutOn) && blockAround(p)) continue;
      if (layoutOn && partAround(p)) continue;
      const w = editable(n);
      if ("owner" in w) add(w.owner, { kind: "text", target: w.target });
    }
    return { els, targets };
  };
  const sendSurvey = () => {
    surveyTimer = null;
    const root = deckRoot();
    if (!on || !root) return;
    // While a text is typed in, its words change with each key: asked once it rests.
    if (session) {
      surveyTimer = setTimeout(sendSurvey, 400);
      return;
    }
    const slide = slideIndex();
    const { els, targets } = surveyParts(root);
    const named = targets.map((t) => JSON.stringify(t));
    const sent = JSON.stringify([slide, named]);
    const s = survey;
    if (s && s.sent === sent) {
      // The same parts drawn anew: the answer holds for the new elements.
      s.els = els;
      return applyLocks();
    }
    // Until the editor answers, a part named as before keeps what it said of it.
    const was = new Map<string, string>();
    if (s && s.slide === slide) for (const [i, why] of s.locks) if (s.keys[i]) was.set(s.keys[i]!, why);
    const locks = new Map<number, string>();
    named.forEach((k, i) => {
      const why = was.get(k);
      if (why) locks.set(i, why);
    });
    survey = { seq: ++surveySeq, slide, els, keys: named, sent, locks };
    applyLocks();
    post({ type: "edit-survey", seq: survey.seq, slide, targets });
  };

  // ---- the selection, for the editor's bar ----

  type Points = { an: Node; ao: number; fn: Node; fo: number };
  /** Where the selection is in the text being edited: the page's own, or the one kept
   *  for it while the page has no focus (the slide moved it, or was rebuilt). */
  const pointsOf = (s: Session): Points | null => {
    const sel = getSelection();
    if (!restoreLater && sel && sel.rangeCount > 0 && sel.anchorNode && sel.focusNode && s.root.contains(sel.anchorNode) && s.root.contains(sel.focusNode)) return { an: sel.anchorNode, ao: sel.anchorOffset, fn: sel.focusNode, fo: sel.focusOffset };
    const m = caretMemo;
    if (m && s.tracked.includes(m.anchor.t) && s.tracked.includes(m.focus.t) && m.anchor.t.node.isConnected && m.focus.t.node.isConnected) return { an: m.anchor.t.node, ao: m.anchor.offset, fn: m.focus.t.node, fo: m.focus.offset };
    return null;
  };
  /** A size as the slide shows it, in whole canvas pixels (a transform does not change it). */
  const fontPx = (el: Element | null): number | null => {
    if (!el) return null;
    const v = parseFloat(getComputedStyle(el).fontSize);
    return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  };
  /** The size the selected words show at (the whole text's with none selected; none when
   *  they differ, for the bar's dash), and the size of the text without a size of its
   *  own (the element around its outermost sized words): only for the bar to show, and
   *  for the editor to turn a fixed size into steps. */
  const textSizes = (s: Session, anchor: Node, range: Range): { px?: number; own?: number } => {
    const sizes = new Set<number | null>();
    const walker = document.createTreeWalker(s.root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!(n as Text).data.trim()) continue;
      if (!range.collapsed && !range.intersectsNode(n)) continue;
      sizes.add(fontPx(n.parentElement));
      if (sizes.size > 1) break;
    }
    let outer: Element | null = null;
    for (let el = anchor.parentElement; el && el !== s.root && s.root.contains(el); el = el.parentElement) if (el.hasAttribute("data-text-size") || el.hasAttribute("data-text-step")) outer = el;
    const px = sizes.size === 1 ? [...sizes][0] : null;
    const own = fontPx(outer ? outer.parentElement : s.root);
    return { ...(px ? { px } : {}), ...(own ? { own } : {}) };
  };
  /** Note the selection for the next mark, and say what the bar needs to know of it. */
  const measure = (s: Session): Record<string, unknown> | null => {
    const p = pointsOf(s);
    if (!p) return null;
    const t = s.tracked.find((x) => x.node === p.an);
    const sameNode = !!t && p.an === p.fn;
    const a = Math.min(p.ao, p.fo);
    const b = Math.max(p.ao, p.fo);
    lastSel = t && sameNode ? { node: t.node, start: a, end: b } : null;
    lastRich = null;
    if (s.kind === "rich") {
      const tf = s.tracked.find((x) => x.node === p.fn);
      if (t && tf) {
        const x = offsetIn(s, t) + p.ao;
        const y = offsetIn(s, tf) + p.fo;
        lastRich = { a: Math.min(x, y), b: Math.max(x, y), node: t.node };
      }
    }
    const marks = { bold: false, italic: false, strike: false, underline: false, link: false, tone: null as string | null, size: null as string | null, highlight: null as string | null, step: null as string | null };
    for (let el: Element | null = p.an.parentElement; el && el !== deckRoot(); el = el.parentElement) {
      const tag = el.tagName;
      if (tag === "STRONG" || tag === "B") marks.bold = true;
      else if (tag === "EM" || tag === "I") marks.italic = true;
      else if (tag === "DEL" || tag === "S") marks.strike = true;
      else if (tag === "U") marks.underline = true;
      else if (tag === "A") marks.link = true;
      marks.tone ??= el.getAttribute("data-text-tone");
      marks.size ??= el.getAttribute("data-text-size");
      marks.highlight ??= el.getAttribute("data-text-highlight");
      marks.step ??= el.getAttribute("data-text-step");
    }
    const range = document.createRange();
    try {
      range.setStart(p.an, p.ao);
      range.setEnd(p.an, p.ao);
      if (p.an !== p.fn || p.ao !== p.fo) {
        const r2 = document.createRange();
        r2.setStart(p.fn, p.fo);
        if (range.compareBoundaryPoints(Range.START_TO_START, r2) <= 0) range.setEnd(p.fn, p.fo);
        else range.setStart(p.fn, p.fo);
      }
    } catch {
      return null;
    }
    const box = range.collapsed ? s.root.getBoundingClientRect() : range.getBoundingClientRect();
    const size = textSizes(s, p.an, range);
    const whole = !!lastSel && lastSel.start === 0 && lastSel.end === lastSel.node.data.length && lastSel.end > 0;
    const ranged = s.kind === "rich" ? !!lastRich && lastRich.b > lastRich.a : !!lastSel && b > a;
    const inMark = s.kind === "rich" ? !!lastRich && lastRich.a === lastRich.b && !!t && t.node.parentElement !== s.root : !!lastSel && a === b && !!t && t.node.parentElement !== s.root;
    // Where it is in the text, so the editor can select it again (after an Undo).
    const ca = charsBefore(s.root, p.an, p.ao);
    const cf = charsBefore(s.root, p.fn, p.fo);
    const at = ca !== null && cf !== null ? { from: Math.min(ca, cf), to: Math.max(ca, cf) } : {};
    return { type: "edit-text", phase: "caret", session: s.id, rect: rectOf(box), vw: vw(), vh: vh(), marks, range: ranged, whole: whole || inMark, ...at, ...size };
  };
  let reportQueued = false;
  const report = () => {
    if (reportQueued) return;
    reportQueued = true;
    requestAnimationFrame(flushReport);
  };
  /** Send the report waiting for the next frame now: a key pressed before that frame
   *  (a double-click on a word, then Ctrl+B at once, or while the slide is busy
   *  redrawing) must reach the editor after the selection it acts on. */
  const flushReport = () => {
    if (!reportQueued) return;
    reportQueued = false;
    const s = session;
    const m = s ? measure(s) : null;
    if (m) post(m);
    if (s) askWords(s);
  };
  /** Words selected in a layout's text with nothing of the typing unsaved: the editor is
   *  asked for its clip of them, so a copy can write them with their marks. */
  const askWords = (s: Session) => {
    const r = lastRich;
    if (s.kind !== "rich" || !s.marks || !r || r.b <= r.a || s.inflight || s.rebuild || s.blocked || changed(s).length > 0) return;
    const base = s.tracked.map((t) => t.original).join("");
    const k = askedWords;
    if (k && k.session === s.id && k.a === r.a && k.b === r.b && k.base === base) return;
    askedWords = { session: s.id, a: r.a, b: r.b, base };
    post({ type: "edit-text", phase: "words", session: s.id, slide: slideIndex(), target: { kind: "rich", original: base, nth: s.nth ?? 0, of: s.of ?? 1, ...(s.part ? { part: s.part } : {}) }, a: r.a, b: r.b });
  };

  /** The editor asked for the text with where its selection is (it puts a mark on
   *  it): sent as a save, the text with the selection first, the selected characters
   *  and the run the caret is in. The editor decides the mark and its range; the edit
   *  goes on after it, with the same words selected once the slide shows the mark.
   *  Nothing goes while a save is on its way; after a mark the slide has not shown yet,
   *  this waits for it. */
  /** How long a save the slide has not shown yet holds a mark asked for after it (the
   *  preview says when it applied the change; a slide that never shows it lets go). */
  const REBUILD_MS = 3000;
  /** The keys that put a mark on the selected words (what is typed after them waits). */
  const MARK_KEYS = new Set(["Mod+B", "Mod+I", "Mod+U", "Mod+Shift+,", "Mod+Shift+."]);
  const holdTyping = (ms: number) => {
    const typed = markWait?.typed ?? "";
    if (markWait) clearTimeout(markWait.timer);
    markWait = { typed, timer: setTimeout(releaseTyping, ms) };
  };
  /** Tell the editor its request for the text and its selection (`keep`) is not answered
   *  with a save, and why. */
  const skip = (s: Session | null, keep: number, why: "changed" | "lost" | "selection" | "refused") => post({ type: "edit-text", phase: "skip", session: s?.id ?? 0, for: keep, why });
  const releaseTyping = () => {
    const w = markWait;
    if (!w) return;
    clearTimeout(w.timer);
    markWait = null;
    const s = session;
    if (!s || !w.typed) return;
    // Typed where the selection is once the mark shows (the same words, selected again),
    // as the same keys typed a moment later would be.
    remember(s);
    replay(s, w.typed);
  };
  const snapshot = (keep: number) => {
    const s = session;
    // Every way out answers the editor, so a mark it asked for never silently does nothing.
    if (!s || !s.marks || s.blocked === "broken") {
      skip(s, keep, "lost");
      return releaseTyping();
    }
    if (s.blocked === "changed") {
      skip(s, keep, "changed");
      return releaseTyping();
    }
    // A save on its way, or a save the slide has not shown yet: this waits for it.
    if (s.inflight || s.rebuild) {
      s.queued = () => snapshot(keep);
      s.queuedKeep = keep;
      return;
    }
    holdTyping(6000);
    // The selection as it is now: a key pressed in the same frame as the selection
    // changed comes before the next report.
    measure(s);
    if (s.kind === "rich") {
      // Offsets into the whole of the layout's text; a run is one text node.
      const r = lastRich;
      const t = r ? s.tracked.find((x) => x.node === r.node) : undefined;
      if (!r || !t) {
        skip(s, keep, "selection");
        return releaseTyping();
      }
      const at = offsetIn(s, t);
      sendCommit(s, s.tracked, { for: keep, a: r.a, b: r.b, run: { a: at, b: at + typed(t).length } });
      return;
    }
    const sel = lastSel;
    const t = sel ? s.tracked.find((x) => x.node === sel.node) : undefined;
    if (!sel || !t) {
      skip(s, keep, "selection");
      return releaseTyping();
    }
    sendCommit(s, [t, ...changed(s).filter((x) => x !== t)], { for: keep, a: sel.start, b: sel.end });
  };

  /** Select what the editor asked for once the slide shows it: the part as a click
   *  would (so the editor checks it again), then its text with those characters. */
  /** The element an editor's selection names, as the slide shows it now. */
  const wantEl = (p: NonNullable<typeof want>["pick"]): Element | null => {
    if (p.kind === "part") return partNamed(p.part);
    if (p.kind === "sized") {
      const all = sizedLike(p.width, p.height);
      return all.length === p.of ? (all[p.nth] ?? null) : null;
    }
    const attr = p.kind === "item" ? "data-lst-i" : "data-lst-b";
    return deckRoot()?.querySelector(`[${attr}="${CSS.escape(`${p.file}#${p.from}-${p.to}`)}"]`) ?? null;
  };
  const tryWant = () => {
    const w = want;
    if (!w || !on) return;
    if (Date.now() > w.until) {
      want = null;
      return;
    }
    if (slideIndex() !== w.slide || gesture || inflightLayout) return;
    const p = w.pick;
    const el = wantEl(p);
    if (!el) return;
    // A new item: the part of that name shows the text it starts with once the slide
    // is rebuilt; until then it is still the one that had the name before. Rebuilt with
    // another editor's words in it already (they typed there at the same moment), it
    // is the one too, and the caret follows their words.
    // (Its own text: an MDX item with a list inside it shows that list's words too.)
    const shown = ((w.text ? textRootIn(el) : null) ?? el).textContent ?? "";
    const expected = w.expect === null || shown.trim() === w.expect.trim() || (el.textContent ?? "").trim() === w.expect.trim();
    if (!expected && shown === w.was) return;
    if (!expected && w.text && w.expect !== null) w.text = { a: keys.follow(w.expect, shown, w.text.a), f: keys.follow(w.expect, shown, w.text.f) };
    if (p.kind === "part") {
      if (part?.el !== el) selectPart(el as HTMLElement);
    } else if (p.kind === "sized") {
      if (sized?.el !== el) pickSized(el);
    } else if (block?.el !== el) {
      const b = blockOf(el);
      if (b) selectBlock(b);
    }
    if (!w.text || p.kind === "sized") {
      want = null;
      return;
    }
    const root = textRootIn(el);
    if (!root) {
      want = null;
      return;
    }
    const s = session;
    if (s && s.root === root) {
      want = null;
      placeChars(s, w.text, true);
      return;
    }
    // Typing elsewhere is saved first; the text is opened once that is done.
    if (s) {
      finish(s);
      if (session) return;
    }
    if (pendingBegin) return;
    want = null;
    beginRoot(root, w.text);
  };

  // ---- messages from the editor ----

  window.addEventListener("message", (e) => {
    if (e.source !== parent) return;
    const d = e.data as { source?: unknown; type?: unknown; on?: unknown; seq?: unknown; ok?: unknown; marks?: unknown; code?: unknown; shifts?: unknown; action?: unknown } | null;
    if (!d || d.source !== cfg.editor || typeof d.type !== "string") return;
    if (d.type === "edit-mode") {
      on = d.on === true;
      const named = (d as { keys?: unknown }).keys;
      if (Array.isArray(named)) bound = new Set(named.filter((k): k is string => typeof k === "string" && k.length <= 40).slice(0, 200));
      blocksOn = on && (d as { blocks?: unknown }).blocks === true;
      layoutOn = on && (d as { layout?: unknown }).layout === true;
      if (!layoutOn) {
        endGesture(true);
        endMarquee(true);
        endGroupDrag(true);
        setPlacing(null);
        stopGroupNudge();
        group = null;
        if (nudge) {
          clearTimeout(nudge.timer);
          restore(nudge.g.saved);
          nudge = null;
        }
        unpickSized();
        selectPart(null, false);
      }
      if (on) {
        announce();
        mountStyle();
        document.documentElement.setAttribute("data-lst-edit-on", "");
        revealHidden(true);
        markPlaceholders();
        // Asked anew: an editor that was off did not keep the last survey.
        clearLocks();
        scheduleSurvey();
      } else {
        document.documentElement.removeAttribute("data-lst-edit-on");
        heldPart = null;
        heldItems = null;
        heldWords = null;
        askedWords = null;
        clipKey = null;
        revealHidden(false);
        markPlaceholders();
        clearLocks();
        setHover(null);
        pendingBegin = null;
        listWait = null;
        wantBlock = null;
        want = null;
        selectBlock(null, false);
        selectPart(null, false);
        if (session) finish(session);
      }
    } else if (d.type === "edit-locks") {
      // The editor's answer to the last survey (an older one's is dropped).
      const m = d as { slide?: unknown; seq?: unknown; locks?: unknown; keep?: unknown };
      const s = survey;
      if (!on || !s || m.seq !== s.seq || m.slide !== s.slide || !Array.isArray(m.locks)) return;
      const next = new Map<number, string>();
      // Parts the editor could not judge this time: as they were.
      if (Array.isArray(m.keep)) for (const i of m.keep.slice(0, keys.surveyMax)) if (typeof i === "number" && s.locks.has(i)) next.set(i, s.locks.get(i)!);
      for (const l of m.locks.slice(0, keys.surveyMax)) {
        const o = (l && typeof l === "object" ? l : {}) as { i?: unknown; why?: unknown };
        if (typeof o.i === "number" && Number.isInteger(o.i) && o.i >= 0 && o.i < s.els.length && typeof o.why === "string" && Object.prototype.hasOwnProperty.call(keys.locks, o.why)) next.set(o.i, o.why);
      }
      s.locks = next;
      applyLocks();
    } else if (d.type === "edit-marks") {
      const m = d as { slide?: unknown; placeholders?: unknown };
      const list = Array.isArray(m.placeholders) ? m.placeholders.slice(0, 200).filter((p): p is { part: string; text: string } => !!p && typeof p === "object" && typeof (p as { part?: unknown }).part === "string" && typeof (p as { text?: unknown }).text === "string" && (p as { text: string }).text.length <= 2000) : [];
      if (typeof m.slide !== "number" || !Number.isInteger(m.slide) || m.slide < 0) return;
      if (list.length) placeholders.set(m.slide, list.map((p) => ({ part: p.part, text: p.text })));
      else placeholders.delete(m.slide);
      // Only the slides the editor named lately: a deck of many slides keeps a few.
      while (placeholders.size > 500) placeholders.delete(placeholders.keys().next().value!);
      markPlaceholders();
    } else if (d.type === "edit-select" && typeof d.seq === "number") {
      // The answer to a hit: a text to type in, a part, a chart.
      const a = d as { seq?: unknown; ok?: unknown; move?: unknown; resize?: unknown };
      if (sized && sized.seq === a.seq) {
        if (a.ok !== true) return unpickSized();
        sized.allow = { move: a.move === true, resize: a.resize === true };
        draw();
        keepDrawing();
        return;
      }
      if (part && part.seq === a.seq) {
        if (a.ok !== true) return selectPart(null, false);
        part.allow = { move: a.move === true, resize: a.resize === true };
        const hk = (d as { handles?: unknown }).handles;
        part.handles = hk === "text" || hk === "picture" || hk === "box" || hk === "line" ? hk : undefined;
        draw();
        keepDrawing();
        return;
      }
      const b = pendingBegin;
      if (!b || b.seq !== d.seq) return;
      pendingBegin = null;
      const lt = (d as { list?: unknown }).list;
      if (d.ok === true && on && !session) start(b, d.marks === true, lt === "item" || lt === "detail" || lt === "nested" ? lt : undefined);
      else if (d.code === "stale" && on && !session) staleClick = { caret: b.caret, range: b.range, shown: b.shown ?? b.owner.textContent ?? "", typed: b.typed, until: Date.now() + 3000, owner: b.owner, rich: b.kind === "rich" };
    } else if (d.type === "edit-result" && inflightLayout && inflightLayout.seq === d.seq) {
      layoutResult(d as Parameters<typeof layoutResult>[0]);
    } else if (d.type === "edit-result") {
      // A save answered while an input method composes: the slide may be drawn anew
      // under it, so the tree noted when it started is no longer the slide's.
      if (composing) answeredInComposition = true;
      const s = session;
      if (!s || !s.inflight || s.inflight.seq !== d.seq) return;
      const done = s.inflight;
      s.inflight = null;
      if (done.list || done.snap) {
        // The list key (or the editor's paste) went with the text: done, the editor opens
        // what comes next (the keys typed meanwhile go there).
        if (d.ok === true && (d as { list?: unknown }).list === "done") {
          for (const [t, v] of done.sent) t.original = v;
          if (done.snap) {
            listWait = { typed: markWait?.typed ?? "", until: Date.now() + 6000 };
            if (markWait) clearTimeout(markWait.timer);
            markWait = null;
          }
          stopStale(s);
          return end(s);
        }
      }
      /** The keys typed after a list key the slide did not take: typed into the text. */
      let rest = false;
      if (d.ok === true) {
        for (const [t, v] of done.sent) t.original = v;
        // (What was typed since is replaced since the text saved now: s.span.)
        // The saved change moved what comes after it in the file, and the end of the
        // texts it changed: moved from the entry it was planned on onto the entry now
        // (a fresh stamp may have come meanwhile), or the saved text's own stamp.
        const shifts = Array.isArray(d.shifts) ? (d.shifts as unknown[]).filter((x): x is [number, number, number] => Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === "number")) : [];
        for (const t of s.tracked) {
          if (t.entry) t.entry = keys.savedEntry(t.entry, done.entries.get(t) ?? t.entry, shifts, done.sent.has(t), done.sent.has(t) ? (t.next ?? null) : null, t.original);
          t.next = null;
        }
        // Another editor's change seen meanwhile still waits for the person.
        if (s.blocked !== "changed") s.blocked = null;
        stopStale(s);
        // A list key the slide did not take (the editor says why): the keys typed after it go in.
        if (done.list) rest = true;
        // A mark drawn before its answer came: the text is read again now; else the
        // next mark (or a click's selection asked for one) waits until the slide shows
        // this save (or a moment has passed).
        const marked = (d as { mark?: unknown }).mark === true;
        const wrote = Array.isArray(d.shifts) && d.shifts.length > 0;
        if (structureChanged(s) && !s.tracked.some((t) => unsaved(s, t))) {
          if (!rederive(s)) return end(s);
          if (done.snap) releaseTyping();
        } else {
          // What the slide drew while the save was on its way is decided now.
          if (!composing) {
            const out = settleTexts(s, "decide");
            afterSettle(s, out);
            if (out.wrote || out.followed) restoreCaret(s);
          }
          if (marked || wrote) {
            if (s.rebuild) clearTimeout(s.rebuild);
            s.rebuild = setTimeout(() => settle(s), REBUILD_MS);
            if (!marked && done.snap) releaseTyping();
          }
          // The editor put no mark on the text it asked for: what was typed meanwhile goes in now.
          else if (done.snap) releaseTyping();
        }
        if (session !== s) return;
        if (rest) releaseWait(s);
        if (session !== s) return;
        const q = s.queued;
        s.queued = null;
        s.queuedKeep = null;
        if (done.endAfter || s.endAfter) {
          s.endAfter = false;
          if (changed(s).length === 0 && !s.inflight) return end(s);
          return commit(s, true);
        }
        if (q) return q();
        if (changed(s).length > 0 && !s.inflight) schedule(s);
      } else {
        // The text sent is not the base now: what it replaced is still to be saved.
        s.span = joinSpan(done.span, s.span);
        const stale = d.code === "stale";
        // A refusal never hides another editor's change that waits for the person.
        if (s.blocked !== "changed") s.blocked = stale ? "stale" : "refused";
        // Behind its file: the page waits for the slide to show the change (what the text
        // says in the file now, when the editor said), quietly for a moment, then says so.
        if (s.blocked === "stale") {
          const was = s.stale;
          s.stale = { text: typeof (d as { text?: unknown }).text === "string" ? (d as { text: string }).text : null, timer: was?.timer ?? setTimeout(() => staleLine(s), STALE_MS), told: was?.told ?? false, again: was?.again ?? false };
        } else stopStale(s);
        // A mark asked for after this save is answered: the text was not saved.
        if (s.queued && s.queuedKeep !== null) skip(s, s.queuedKeep, "refused");
        s.queued = null;
        s.queuedKeep = null;
        // Esc pressed meanwhile still ends the edit once the slide caught up and the text is saved.
        s.endAfter = s.blocked === "stale" ? s.endAfter || done.endAfter : false;
        if (done.list) {
          // The key waits for the slide to catch up, with the keys typed after it; refused
          // for another reason (the editor says why), it is let go and they are typed in.
          if (s.blocked === "stale") {
            s.key = done.list;
            if (listWait) listWait.until = Infinity;
            else listWait = { typed: "", until: Infinity };
          } else rest = true;
        }
        if (done.snap) releaseTyping();
        if (structureChanged(s) && !s.tracked.some((t) => unsaved(s, t))) {
          // The slide rebuilt the text meanwhile (another editor's mark): read again.
          if (!rederive(s)) return end(s);
          caughtUp(s, null, true);
        } else if (!composing) {
          // What the slide drew meanwhile is decided now: the change the save was refused
          // for, when the slide shows it already, goes under the person's typing.
          const out = settleTexts(s, s.blocked === "stale" ? "rebase" : "decide");
          afterSettle(s, out);
          if (out.wrote || out.followed) restoreCaret(s);
          caughtUp(s, out);
        }
        if (session === s && rest) releaseWait(s);
      }
      postState(s);
    } else if (d.type === "edit-conflict") {
      // The person chose, for a text another editor changed while they typed: their text
      // over the other one (only while the slide shows the text the notice showed), or the
      // other text with their typing put away.
      const c = d as { session?: unknown; use?: unknown; theirs?: unknown };
      const s = session;
      if (!s || c.session !== s.id || s.blocked !== "changed" || typeof c.theirs !== "string") return;
      if (c.theirs !== theirsOf(s).slice(0, 4000)) return postChanged(s);
      if (c.use === "mine") {
        for (const t of s.tracked) {
          if (t.theirs !== undefined) t.original = t.theirs;
          t.theirs = undefined;
        }
        // What the person replaced is not known against the other text.
        s.span = "unknown";
        s.blocked = null;
        commit(s);
      } else if (c.use === "theirs") {
        // The caret stays next to the characters it was at, in the other text.
        const was = s.tracked.map((t) => t.latest).join("");
        const to = theirsOf(s);
        const at = caretMemo?.chars;
        for (const t of s.tracked) {
          const v = t.theirs ?? t.original;
          t.original = v;
          t.latest = v;
          t.dom = undefined;
          t.slide = null;
          if (t.node.data !== v) writeOwn(t.node, v);
          t.theirs = undefined;
        }
        s.span = null;
        s.blocked = null;
        if (s.timer) clearTimeout(s.timer);
        s.timer = null;
        placeChars(s, at ? { a: keys.follow(was, to, at.a), f: keys.follow(was, to, at.f) } : { a: to.length, f: to.length }, true);
      }
      postState(s);
    } else if (d.type === "edit-clip") {
      // The editor's clip for what it selected, written on the next copy if it still is.
      const c = d as { id?: unknown; slide?: unknown; part?: unknown; words?: unknown; clip?: unknown };
      const clip = (c.clip ?? null) as { json?: unknown; plain?: unknown } | null;
      const id = typeof c.id === "number" && Number.isInteger(c.id) && c.id > 0 ? c.id : 0;
      const slide = typeof c.slide === "number" && Number.isInteger(c.slide) ? c.slide : -1;
      const held = id && slide >= 0 && clip && typeof clip.json === "string" && typeof clip.plain === "string" && clip.json.length <= 65536 && clip.plain.length <= 65536 ? { id, slide, json: clip.json, plain: clip.plain } : null;
      const w = (c.words ?? null) as { session?: unknown; a?: unknown; b?: unknown } | null;
      const items = (c as { items?: unknown }).items;
      if (Array.isArray(items)) heldItems = held ? { ...held, items: items.filter((x): x is string => typeof x === "string").slice(0, 16) } : null;
      else if (typeof c.part === "string") heldPart = held ? { ...held, part: c.part } : null;
      else if (w && typeof w.session === "number" && typeof w.a === "number" && typeof w.b === "number") heldWords = held ? { ...held, session: w.session, a: w.a, b: w.b } : null;
    } else if (d.type === "edit-place") {
      // The editor's placing cursor for a new item, or its question for a free spot.
      const w = d as { arm?: unknown; spot?: unknown };
      const num = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
      if (w.spot && typeof w.spot === "object") {
        const z = w.spot as { w?: unknown; h?: unknown };
        if (!on || !layoutOn || !num(z.w, 1, CANVAS_W) || !num(z.h, 0, CANVAS_H)) return;
        return placeAt(keys.spot({ w: z.w, h: Math.max(1, z.h) }, contentBoxes()));
      }
      const a = w.arm as { kind?: unknown; w?: unknown; h?: unknown } | null | undefined;
      if (a === null) return setPlacing(null);
      if (!on || !layoutOn || !a || typeof a !== "object" || typeof a.kind !== "string" || !PLACE_KINDS.includes(a.kind) || !num(a.w, 1, CANVAS_W) || !num(a.h, 0, CANVAS_H)) return;
      if (session) finish(session);
      setPlacing({ kind: a.kind, w: a.w, h: a.h });
    } else if (d.type === "edit-stop") {
      const keep = (d as { keep?: unknown }).keep;
      if (typeof keep === "number" && Number.isInteger(keep) && keep >= 0) return snapshot(keep);
      pendingBegin = null;
      if (session) finish(session);
    } else if (d.type === "edit-preview") {
      const n = ((d as { nudge?: unknown }).nudge ?? {}) as { dx?: unknown; dy?: unknown };
      if (on && !session && typeof n.dx === "number" && typeof n.dy === "number" && Math.abs(n.dx) <= 10 && Math.abs(n.dy) <= 10) (group ? groupNudgeBy : nudgeBy)(Math.round(n.dx), Math.round(n.dy));
    } else if (d.type === "edit-select" && (d as { follow?: unknown }).follow) {
      // The moved block, selected where the slide shows it.
      const w = (d as { follow: { file?: unknown; from?: unknown; to?: unknown; kind?: unknown } }).follow;
      if (typeof w.file !== "string" || typeof w.from !== "number" || typeof w.to !== "number" || (w.kind !== "block" && w.kind !== "item")) return;
      wantBlock = { file: w.file, from: w.from, to: w.to, kind: w.kind, until: Date.now() + 6000 };
      // The old selection goes; the moved block is selected (and reported) where it lands.
      selectBlock(null, false);
      trySelectBlock();
    } else if (d.type === "edit-select" && (d as { pick?: unknown }).pick === null) {
      wantBlock = null;
      want = null;
      stopGroupNudge();
      group = null;
      draw();
      selectBlock(null, false);
      selectPart(null, false);
      // Esc from the editor: the picked chart is let go too.
      if ((d as { all?: unknown }).all === true) unpickSized();
    } else if (d.type === "edit-select" && Array.isArray((d as { items?: unknown }).items)) {
      // Several parts, as the editor decided: a frame on each; what the page had selected goes.
      const w = d as { slide?: unknown; items: unknown[] };
      const names = w.items.filter((x): x is string => typeof x === "string" && (PART_NAME.test(x) || LAYER_PART.test(x))).slice(0, 16);
      if (typeof w.slide !== "number" || names.length < 2) return;
      wantBlock = null;
      want = null;
      stopGroupNudge();
      selectBlock(null, false);
      selectPart(null, false);
      unpickSized();
      if (session) finish(session);
      group = { slide: w.slide, names };
      draw();
      keepDrawing();
    } else if (d.type === "edit-select" && typeof (d as { walk?: unknown }).walk === "string") {
      // Tab, Shift+Tab, and "Select what is underneath" (where the menu was opened).
      const w = d as { slide?: unknown; walk?: unknown };
      if (!on || !layoutOn || session || w.slide !== slideIndex()) return;
      if (w.walk === "next" || w.walk === "prev") walkParts(w.walk === "next" ? 1 : -1);
      else if (w.walk === "under" && lastMenuAt) selectUnder(lastMenuAt.x, lastMenuAt.y);
    } else if (d.type === "edit-select" && (d as { every?: unknown }).every === true) {
      // Select all: a box over all of the slide, reported as one the person drew.
      const w = d as { slide?: unknown };
      const r = deckRoot()?.getBoundingClientRect();
      if (!on || !layoutOn || session || w.slide !== slideIndex() || !r) return;
      reportBox({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }, false);
    } else if (d.type === "edit-select") {
      const w = d as { slide?: unknown; pick?: unknown; text?: unknown };
      const pick = w.pick as Record<string, unknown> | null | undefined;
      const n = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e7;
      const t = w.text as { from?: unknown; to?: unknown } | undefined;
      if (!n(w.slide) || !pick || typeof pick !== "object") return;
      let p: NonNullable<typeof want>["pick"] | null = null;
      if (pick.kind === "part" && typeof pick.part === "string" && (PART_NAME.test(pick.part) || LAYER_PART.test(pick.part))) p = { kind: "part", part: pick.part };
      else if ((pick.kind === "block" || pick.kind === "item") && typeof pick.file === "string" && pick.file.length <= 300 && n(pick.from) && n(pick.to)) p = { kind: pick.kind, file: pick.file, from: pick.from as number, to: pick.to as number };
      else if (pick.kind === "sized" && n(pick.width) && n(pick.height) && n(pick.nth) && n(pick.of)) p = { kind: "sized", width: pick.width as number, height: pick.height as number, nth: pick.nth as number, of: pick.of as number };
      if (!p) return;
      const text = t && n(t.from) && n(t.to) && (t.from as number) <= (t.to as number) ? { a: t.from as number, f: t.to as number } : null;
      const ex = (d as { expect?: unknown }).expect;
      // What the named element shows before the slide is rebuilt (none: it is new).
      const now = wantEl(p);
      want = { slide: w.slide as number, pick: p, text, expect: typeof ex === "string" && ex.length <= 2000 ? ex : null, until: Date.now() + 6000, was: now ? (((text ? textRootIn(now) : null) ?? now).textContent ?? "") : null };
      tryWant();
    }
  });

  // ---- the person's input ----

  const inSession = (n: EventTarget | null) => !!session && n instanceof Node && session.root.contains(n);
  /** Enter, or a key that types a character (not a space, not a shortcut). */
  const startsTyping = (e: KeyboardEvent): boolean => {
    if (e.key === "Enter") return !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    if (Array.from(e.key).length !== 1 || e.key === " ") return false;
    // AltGr (Ctrl+Alt on Windows and Linux) types characters; Option does on a Mac.
    const altGr = !mac && e.ctrlKey && e.altKey && !e.metaKey;
    return altGr || (!e.metaKey && !e.ctrlKey);
  };
  /** Keys pressed down in Edit mode: their release is the editor's too, also when the
   *  key itself ended Edit mode (Esc), so the deck never hears half a key. */
  const downInEdit = new Set<string>();
  // A key released while the page had no focus never reaches it.
  window.addEventListener("blur", () => {
    downInEdit.clear();
    // An input method cut off with the window: its end may never come.
    composing = false;
  });
  const stop = (e: Event) => {
    if (e.type === "keyup" && downInEdit.delete((e as KeyboardEvent).code)) return void e.stopImmediatePropagation();
    if (!on) return;
    e.stopImmediatePropagation();
  };

  /** The browser is applying the person's input (between beforeinput and input),
   *  or an input method is composing: the page's own mutations are typing then. */
  let typing = false;
  let composing = false;
  /** The records the observer gets in the same task as an input are the person's own
   *  typing, not the slide drawing anew. */
  let inputTick = false;
  const markInput = () => {
    inputTick = true;
    // The observer's records for the input were queued before this (when the browser
    // changed the text), so they are delivered first.
    queueMicrotask(() => (inputTick = false));
  };
  /** What an input replaces in a layout's text: the selection it types over, the
   *  stretch it changed (the text before and after it compared) and the browser's own
   *  ranges for it where it gives them (a deletion, a spelling fix), noted against the
   *  text the next save starts from as how much of its start and end stays. A change the
   *  page cannot follow (an input method composing) makes it unknown, and the editor
   *  then guesses it. */
  let inputBefore: { s: Session; text: string; p: number; s2: number; want?: string } | null = null;
  const noteRange = (s: Session, e: InputEvent) => {
    inputBefore = null;
    if (s.kind !== "rich") return;
    const text = s.tracked.map((t) => t.latest).join("");
    const len = text.length;
    if (composing || e.isComposing || (s.root.textContent ?? "").length !== len) {
      s.span = joinSpan(s.span, "unknown");
      return;
    }
    const c = caretChars(s);
    if (!c) {
      s.span = joinSpan(s.span, "unknown");
      return;
    }
    let p = c.a;
    let s2 = len - c.b;
    let ranges: StaticRange[] = [];
    try {
      ranges = typeof e.getTargetRanges === "function" ? e.getTargetRanges() : [];
    } catch {
      ranges = [];
    }
    for (const g of ranges) {
      const a = s.root.contains(g.startContainer) ? charsBefore(s.root, g.startContainer, g.startOffset) : null;
      const b = s.root.contains(g.endContainer) ? charsBefore(s.root, g.endContainer, g.endOffset) : null;
      if (a === null || b === null || a > b || b > len) continue;
      p = Math.min(p, a);
      s2 = Math.min(s2, len - b);
    }
    // Letters typed over the selection: what the text should read after them.
    const want = e.inputType === "insertText" && typeof e.data === "string" && e.data.length > 0 ? text.slice(0, c.a) + e.data + text.slice(c.b) : undefined;
    inputBefore = { s, text, p, s2, ...(want !== undefined ? { want } : {}) };
  };
  /** Firefox takes the space after a word away when all of a mark's text is typed over
   *  ("Hire **four** riders", "four" double-clicked and retyped, reads "Hire fiveriders"):
   *  when the input left the text it should have but for spaces, they are put back, each
   *  into the text node after it (a space after a marked word stays outside the mark). */
  const keepSpaces = (s: Session) => {
    const want = inputBefore?.s === s ? inputBefore.want : undefined;
    if (want === undefined) return;
    const now = s.tracked.map((t) => t.latest).join("");
    if (now.length >= want.length) return;
    const sp = (ch: string) => (ch === "\u00a0" ? " " : ch);
    const missing: number[] = [];
    let j = 0;
    for (let i = 0; i < want.length; i++) {
      if (j < now.length && sp(now[j]!) === sp(want[i]!)) j++;
      else if (sp(want[i]!) === " ") missing.push(i);
      else return;
    }
    if (j !== now.length) return;
    // In order: each space goes where `want` has it, in the text as it reads by then.
    for (const i of missing) {
      let at = 0;
      for (let k = 0; k < s.tracked.length; k++) {
        const t = s.tracked[k]!;
        const len = t.latest.length;
        if (i < at + len || k === s.tracked.length - 1) {
          t.node.insertData(i - at, " ");
          readNode(t, t.node.data);
          break;
        }
        at += len;
      }
    }
  };
  /** The input applied: what it changed, against the text before it. */
  const noteChanged = (s: Session) => {
    const w = inputBefore;
    inputBefore = null;
    if (!w || w.s !== s || s.kind !== "rich") return;
    const was = w.text;
    const now = s.tracked.map((t) => t.latest).join("");
    let pre = 0;
    while (pre < was.length && pre < now.length && was[pre] === now[pre]) pre++;
    let suf = 0;
    while (suf < was.length - pre && suf < now.length - pre && was[was.length - 1 - suf] === now[now.length - 1 - suf]) suf++;
    s.span = joinSpan(s.span, { p: Math.min(w.p, pre), s: Math.min(w.s2, suf) });
  };
  window.addEventListener(
    "beforeinput",
    (e) => {
      if (!on) return;
      e.stopImmediatePropagation();
      if (inSession(e.target)) {
        typing = true;
        // An input cancelled after this (by the page itself, or the browser) brings no
        // input event: the records after this task are the slide's again.
        setTimeout(() => {
          typing = false;
        }, 0);
        noteRange(session!, e as InputEvent);
        // (The tree noted when a composition started is kept until it ends: some
        // browsers end it before its last input.)
        if (!composing && !composeShape) noteShape(session!);
      }
    },
    true,
  );
  window.addEventListener(
    "compositionstart",
    (e) => {
      if (session && inSession(e.target)) noteShape(session);
      composeShape = !!shapeBefore;
      answeredInComposition = false;
      composing = true;
    },
    true,
  );
  window.addEventListener(
    "compositionend",
    (e) => {
      composing = false;
      markInput();
      const s = session;
      if (!s || !inSession(e.target)) return;
      // What the input method left in the text is read now (its own inputs were not), as
      // the person's change to what the node showed; what the slide drew meanwhile is
      // decided now.
      const ok = readTyped(s);
      composeShape = false;
      if (!ok) return unfollowed(s);
      const out = settleTexts(s, s.blocked === "stale" ? "rebase" : "decide");
      afterSettle(s, out);
      if (out.wrote || out.followed) restoreCaret(s);
      caughtUp(s, out);
      if (session !== s) return;
      remember(s);
      schedule(s);
      postState(s);
    },
    true,
  );

  /** Read what the page shows into the session. A root that held one text node
   *  keeps one: the browser may replace or remove it while the person types (a
   *  line break element after deleting everything, a new node after retyping). */
  /** The person's input in a node: their text now (keys.typed: over a slide's text the
   *  page had not decided yet, as their change to it). */
  const readNode = (t: Tracked, now: string) => setView(t, keys.typed(viewOf(t), now, keys.follow));
  const readTyped = (s: Session): boolean => {
    if (s.single) {
      const t = s.tracked[0]!;
      const now = (s.root.textContent ?? "");
      const kids = Array.from(s.root.childNodes);
      if (kids.length !== 1 || kids[0] !== t.node) {
        // One text node again, the caret kept where it was.
        const caret = caretInRoot(s.root) ?? now.length;
        for (const k of kids) if (k !== t.node) k.remove();
        if (!t.node.isConnected || t.node.parentNode !== s.root) s.root.appendChild(t.node);
        t.node.data = now;
        placeCaret(t.node, Math.min(caret, now.length));
      }
      readNode(t, now);
      return true;
    }
    // Several text nodes (prose with marks). Typing into text that is not the source's
    // (inline code) crosses formatting.
    for (const [n, v] of s.others) if (!n.isConnected || n.data !== v) return false;
    const known = new Set<Node>([...s.tracked.map((t) => t.node), ...s.others.keys()]);
    let same = s.tracked.every((t) => t.node.isConnected && s.root.contains(t.node));
    const walker = document.createTreeWalker(s.root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n && same; n = walker.nextNode()) if (!known.has(n) && (n as Text).data.length > 0) same = false;
    if (same) {
      for (const t of s.tracked) readNode(t, t.node.data);
      return true;
    }
    // The browser removed a node or made a new one (typing over a selection that
    // crosses a mark, deleting the last letter of a bold word). A layout's text goes
    // as one string, its marks kept by the editor from the file: the slide's own nodes
    // are put back as they were before the input, with the text as it reads now, so
    // the slide's code finds its nodes where it left them when it draws the saved text.
    // An MDX text, whose nodes each map to their own place in the file, cannot be.
    return s.kind === "rich" && reshape(s);
  };
  /** The element tree of the text being edited before the browser applies an input:
   *  each element's children (a layout text with marks). */
  let shapeBefore: { root: HTMLElement; kids: Map<Node, Node[]> } | null = null;
  /** The noted tree is the one from the start of a composition, and whether a save was
   *  answered since (the slide may have drawn the text anew). */
  let composeShape = false;
  let answeredInComposition = false;
  const noteShape = (s: Session) => {
    if (s.single) return;
    const kids = new Map<Node, Node[]>();
    const walk = (n: Node) => {
      kids.set(n, Array.from(n.childNodes));
      for (const c of Array.from(n.childNodes)) if (c.nodeType === Node.ELEMENT_NODE) walk(c);
    };
    walk(s.root);
    shapeBefore = { root: s.root, kids };
  };
  /** Put the noted tree back and the text as it reads now into its text nodes: what was
   *  typed goes into the node of the character before it (the one after it at the
   *  start), as the editor gives typed characters that character's marks. */
  const reshape = (s: Session): boolean => {
    const shape = shapeBefore;
    if (!shape || shape.root !== s.root || s.others.size > 0 || !s.root.isConnected || (composeShape && answeredInComposition)) return false;
    // While an input method composes, its text stays as the browser shows it; the
    // end of the composition reads it again.
    if (composing) return true;
    const now = s.root.textContent ?? "";
    const sel = getSelection();
    const inside = !!sel && sel.rangeCount > 0 && !!sel.anchorNode && !!sel.focusNode && s.root.contains(sel.anchorNode) && s.root.contains(sel.focusNode);
    const ca = inside ? charsBefore(s.root, sel!.anchorNode!, sel!.anchorOffset) : null;
    const cf = inside ? charsBefore(s.root, sel!.focusNode!, sel!.focusOffset) : null;
    for (const [el, kids] of shape.kids) if (el.nodeType === Node.ELEMENT_NODE) (el as Element).replaceChildren(...kids);
    const before = s.tracked.map((t) => t.latest);
    const was = before.join("");
    let pre = 0;
    while (pre < was.length && pre < now.length && was[pre] === now[pre]) pre++;
    let suf = 0;
    while (suf < was.length - pre && suf < now.length - pre && was[was.length - 1 - suf] === now[now.length - 1 - suf]) suf++;
    // Never between the two halves of a character outside the basic plane.
    const low = (str: string, i: number) => i > 0 && i < str.length && /[\udc00-\udfff]/.test(str[i]!);
    while (pre > 0 && (low(was, pre) || low(now, pre))) pre--;
    while (suf > 0 && (low(was, was.length - suf) || low(now, now.length - suf))) suf--;
    const put = now.slice(pre, now.length - suf);
    const cutTo = was.length - suf;
    // The node of the character before the change (the first node at the very start).
    let home = 0;
    for (let i = 0, at = 0; i < before.length; at += before[i]!.length, i++) {
      if (pre > at && pre <= at + before[i]!.length) {
        home = i;
        break;
      }
    }
    let at = 0;
    s.tracked.forEach((t, i) => {
      const from = at;
      const v = before[i]!;
      at += v.length;
      const keep = (x: number, y: number) => v.slice(Math.max(0, x - from), Math.max(0, y - from));
      const head = keep(from, Math.min(from + v.length, pre));
      const tail = keep(Math.max(from, cutTo), from + v.length);
      const next = head + (i === home ? put : "") + tail;
      if (t.node.data !== next) t.node.data = next;
      readNode(t, next);
    });
    if (ca !== null && cf !== null) {
      const pa = pointAt(s.root, ca, ca > cf);
      const pf = pointAt(s.root, cf, cf > ca);
      try {
        if (pa && pf) sel!.setBaseAndExtent(pa.node, pa.offset, pf.node, pf.offset);
      } catch {
        // a node that went away
      }
    }
    return true;
  };

  /** Typing the page cannot follow: the editor says so, nothing more is saved, and the
   *  tree from before it is kept for Esc to put the text back. */
  const unfollowed = (s: Session) => {
    if (s.blocked !== "broken") {
      post({ type: "edit-text", phase: "miss", slide: slideIndex(), rect: rectOf(s.root.getBoundingClientRect()), vw: vw(), vh: vh(), why: "mixed" });
      // (Not a tree from before a save was answered: the slide may have drawn anew.)
      if (shapeBefore?.root === s.root && !(composeShape && answeredInComposition)) s.revert = shapeBefore.kids;
    }
    s.blocked = "broken";
  };

  document.addEventListener(
    "input",
    (e) => {
      typing = false;
      markInput();
      const s = session;
      if (!s || !inSession(e.target)) return;
      if (!readTyped(s)) return unfollowed(s);
      keepSpaces(s);
      noteChanged(s);
      // Typing on goes on saving after a refusal, never over another editor's change
      // that waits for the person, nor before the slide caught up with the change a save
      // was refused for (the reconcile saves it then).
      if (s.blocked === "refused" || (s.blocked === "broken" && !s.revert)) s.blocked = null;
      remember(s);
      if (!composing) schedule(s);
      postState(s);
      report();
    },
    true,
  );

  document.addEventListener("selectionchange", () => {
    if (!session) return;
    // Not while the slide is being written (the observer puts the caret back first), nor
    // while an input method composes (the slide may write under it; its end notes it).
    if (!typing && !composing) remember(session);
    report();
  });

  // Keys: the text being edited keeps what typing needs (its characters, the caret,
  // the clipboard; Enter and Esc end the edit here, saved first; Tab stays in it).
  // Every other key goes to the editor, which decides what it means as it does for
  // its own keys; the keys it binds are held back from the browser here.
  window.addEventListener(
    "keydown",
    (e) => {
      // Keys the editor sends the deck (its previous and next buttons) are not typing.
      if (!on || !e.isTrusted) return;
      downInEdit.add(e.code);
      flushReport();
      e.stopImmediatePropagation();
      // A placing cursor out: Esc puts it away, Enter places the item at the first free
      // spot beside the slide's content.
      if (placing && !session && !e.isComposing && (e.key === "Escape" || e.key === "Enter")) {
        e.preventDefault();
        if (e.key === "Escape") {
          setPlacing(null);
          post({ type: "edit-place", phase: "cancel" });
        } else placeAt(keys.spot({ w: placing.w, h: Math.max(1, placing.h) }, contentBoxes()));
        return;
      }
      // After a list key, until the text it selects opens: what is typed is kept for it.
      if (listWait && Date.now() > listWait.until) listWait = null;
      if (listWait && !e.isComposing) {
        // Esc with keys kept, or a key waiting to be pressed again: they go in first.
        if (e.key === "Escape" && (listWait.typed || session?.key)) {
          e.preventDefault();
          listWait.leave = true;
          return;
        }
        if (e.key === "Escape") listWait = null;
        else if (keepKey(listWait, e)) return;
      }
      // While a mark is on its way: what is typed is kept, and typed after it.
      if (markWait && session && !e.isComposing) {
        if (e.key === "Escape") releaseTyping();
        else if (keepKey(markWait, e, false)) return;
      }
      const s = session;
      const here = !!s && (inSession(e.target) || inSession(document.activeElement));
      const unsaved = !!s && (changed(s).length > 0 || !!s.inflight);
      if (s && here && keys.keeps(e, true, unsaved, mac)) {
        // In a bullet's text: Enter cuts it in two at the caret, Backspace at its start
        // joins it to the one before, Delete at its end joins the next one to it, Tab
        // makes it the second line of the one above (on an MDX slide: an item under it),
        // Shift+Tab brings it out again (all with the text, one change); Up and Down at
        // its first or last line go on to the text above or below.
        if (s.list && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const c = caretChars(s);
          let sent = false;
          if (c && e.key === "Enter" && !e.shiftKey) sent = listKey(s, "split", c.b);
          else if (c && e.key === "Backspace" && !e.shiftKey && ((c.collapsed && c.a === 0) || blankNow(s)) && joins(s)) sent = listKey(s, "join", 0);
          else if (c && e.key === "Delete" && !e.shiftKey && c.collapsed && c.a === textLength(s) && joins(s)) sent = listKey(s, "joinNext", c.a);
          else if (c && e.key === "Tab") sent = e.shiftKey ? outdents(s) && listKey(s, "outdent", c.a) : joins(s) && listKey(s, "indent", c.a);
          else if (c && c.collapsed && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && atLineEdge(s, e.key === "ArrowUp" ? "up" : "down")) sent = listKey(s, e.key === "ArrowUp" ? "up" : "down", c.a);
          if (sent) {
            e.preventDefault();
            return;
          }
        }
        // Shift+Enter: a text on a slide takes no line break. Said once; the edit goes on.
        if (!e.isComposing && e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          if (!toldBreak) {
            toldBreak = true;
            post({ type: "edit-text", phase: "miss", slide: slideIndex(), rect: rectOf(s.root.getBoundingClientRect()), vw: vw(), vh: vh(), why: "break" });
          }
          return;
        }
        if (!e.isComposing && (e.key === "Enter" || e.key === "Escape")) {
          e.preventDefault();
          if (s.blocked === "refused") s.blocked = null;
          finish(s);
        } else if (e.key === "Tab") e.preventDefault();
        return;
      }
      // Ctrl/Cmd+C, X or V with no text being typed: the page's own clipboard events
      // carry them, the one place every browser lets a page write the clipboard on a key
      // (and read it), with an editable place focused for that moment, without which
      // WebKit fires none. A copy or cut writes the editor's clip for the selected part;
      // with none here the key goes to the editor, which says why.
      const kn = keys.name(e, mac);
      if (!s && !e.isComposing && (kn === "Mod+C" || kn === "Mod+X" || kn === "Mod+V")) {
        if (kn === "Mod+V") catchKey(" ");
        else if (heldNow()) {
          catchKey(heldNow()!.plain);
          clipKey = { cut: kn === "Mod+X", key: e, unsaved };
          setTimeout(() => {
            // No clipboard event came: the editor copies, as for its own key.
            const k = clipKey;
            if (!k || k.key !== e) return;
            clipKey = null;
            post({ type: "edit-key", key: e.key, code: e.code, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey, typing: false, unsaved: k.unsaved });
          }, 0);
          return;
        }
      }
      // A part with text selected, nothing being typed: Enter or a letter starts editing
      // its text, the caret at its end (a letter is typed there, also the ones that
      // follow before the editor answers).
      const obj = !s ? (part?.el ?? block?.el ?? null) : null;
      if (obj && !e.isComposing && startsTyping(e)) {
        const p = pendingBegin;
        if (p && obj.contains(p.owner)) {
          e.preventDefault();
          if (e.key !== "Enter") p.typed += e.key;
          return;
        }
        const root = textRootIn(obj);
        if (root) {
          e.preventDefault();
          beginRoot(root, "end", e.key === "Enter" ? "" : e.key);
          return;
        }
      }
      if (bound.has(keys.name(e, mac))) {
        e.preventDefault();
        // A shortcut held back for the editor while typing (a mark, most likely): what
        // is typed until it answers waits, so it lands after the mark, not under it.
        if (s && here && s.marks && MARK_KEYS.has(keys.name(e, mac))) holdTyping(400);
      }
      post({ type: "edit-key", key: e.key, code: e.code, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey, typing: here, unsaved });
    },
    true,
  );
  // A paste in Edit mode. A picture pasted while no text is being edited is offered to
  // the editor, which asks the person first. Anything else goes to the editor as what
  // the clipboard handed over (plain text, HTML, the editor's own copy), on the key that
  // started it: the editor reads it as untrusted and decides what it becomes, on its own
  // selection (in a layout's text being typed: at the caret, with its marks). In other
  // texts being typed (a Markdown text, a string in code) it is typed here, its lines
  // joined with spaces. Nothing pasted is written by this side. A file dragged over the
  // page makes the editor raise its own drop zone over the stage (the drop never lands
  // in deck code's window).
  window.addEventListener(
    "paste",
    (e) => {
      if (!on) return;
      e.stopImmediatePropagation();
      if (!e.isTrusted) return;
      const s = session;
      const dt = e.clipboardData;
      if (!s) {
        const file = Array.from(dt?.files ?? []).find((f) => f.type.startsWith("image/"));
        if (file) {
          e.preventDefault();
          if (file.size === 0 || file.size > 25 * 1024 * 1024) return;
          void file.arrayBuffer().then((data) => post({ type: "edit-file", name: file.name, mime: file.type, data }));
          return;
        }
      }
      const get = (type: string, max: number) => {
        try {
          const v = dt?.getData(type) ?? "";
          return v.length <= max ? v : "";
        } catch {
          return "";
        }
      };
      // The editor's own type (CLIP_MIME in model/clipboard.ts).
      const clip = { plain: get("text/plain", 65536), html: get("text/html", 524288), json: get("application/x-liebstoeckel-edit+json", 65536) };
      if (s && (s.kind !== "rich" || !s.marks)) {
        e.preventDefault();
        const text = clip.plain
          .split(/\r\n|\r|\n|\u2028|\u2029/)
          .map((x) => x.replace(/[\u0000-\u001f\u007f]/g, " ").trim())
          .filter(Boolean)
          .join(" ");
        if (text && inSession(document.activeElement)) document.execCommand("insertText", false, text);
        return;
      }
      e.preventDefault();
      if (!clip.plain && !clip.html && !clip.json) return;
      // What is typed until the editor answers waits, and goes after the pasted words.
      if (s) holdTyping(400);
      post({ type: "edit-key", key: "v", code: "KeyV", ctrl: !mac, meta: mac, alt: false, shift: false, typing: !!s, unsaved: !!s && (changed(s).length > 0 || !!s.inflight), clip });
    },
    true,
  );
  // A copy or cut in Edit mode. With a part selected and the editor's clip for it here,
  // that clip is written (its own type beside plain text) and the editor told, which
  // says so and, for a cut, takes the part out. In a layout's text being typed, words
  // selected with nothing unsaved are written as the editor's clip of them (their marks
  // and colours as the file has them), a cut then deletes them as typing does; any other
  // selection is copied by the browser as it is. Deck code hears none of it.
  const onClipEvent = (e: ClipboardEvent) => {
    if (!on) return;
    e.stopImmediatePropagation();
    if (!e.isTrusted) return;
    const cut = e.type === "cut";
    const dt = e.clipboardData;
    const s = session;
    const write = (h: Held) => {
      if (!dt) return false;
      try {
        dt.setData("text/plain", h.plain);
        dt.setData("application/x-liebstoeckel-edit+json", h.json);
      } catch {
        return false;
      }
      e.preventDefault();
      post({ type: "edit-copy", id: h.id, cut });
      return true;
    };
    if (s) {
      const w = heldWords;
      const r = lastRich;
      if (!w || !r || s.kind !== "rich" || !s.marks || w.session !== s.id || w.slide !== slideIndex() || r.a !== w.a || r.b !== w.b || s.inflight || changed(s).length > 0) return;
      // What is selected is still what the clip says (the slide was not rebuilt under it).
      const shown = (getSelection()?.toString() ?? "").replace(/\u00a0/g, " ");
      if (shown !== w.plain.replace(/\u00a0/g, " ")) return;
      if (write(w) && cut && inSession(document.activeElement)) document.execCommand("delete");
      return;
    }
    // Only for the key let through for it (the browser's own menu copies as it does).
    const k = clipKey;
    if (!k) return;
    clipKey = null;
    const h = heldNow();
    const ok = !!h && k.cut === cut && write(h);
    // Nothing of the editor's could be written: the key goes to it as a key.
    if (!ok) post({ type: "edit-key", key: k.key.key, code: k.key.code, ctrl: k.key.ctrlKey, meta: k.key.metaKey, alt: k.key.altKey, shift: k.key.shiftKey, typing: false, unsaved: k.unsaved });
  };
  window.addEventListener("copy", onClipEvent as EventListener, true);
  window.addEventListener("cut", onClipEvent as EventListener, true);
  /** An editable place outside the slide that has the focus only for the moment a copy,
   *  cut or paste key is pressed with no text being typed (WebKit fires the clipboard's
   *  events only with an editable focus, so Safari would paste nothing). Its text is
   *  selected so a copy and a cut have something to act on; what they write is set in
   *  their event. Deck code never sees it or its events. */
  let catcher: HTMLTextAreaElement | null = null;
  let catcherBack: Element | null = null;
  const catchKey = (fill: string) => {
    if (!catcher || !catcher.isConnected) {
      catcher = document.createElement("textarea");
      catcher.setAttribute("data-lst-clip", "");
      catcher.setAttribute("aria-hidden", "true");
      catcher.tabIndex = -1;
      catcher.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;border:0;padding:0;margin:0;resize:none;overflow:hidden;z-index:-1;";
      document.documentElement.appendChild(catcher);
    }
    const active = document.activeElement;
    if (active !== catcher) catcherBack = active;
    catcher.value = (fill || " ").slice(0, 2000);
    catcher.focus({ preventScroll: true });
    catcher.select();
    // Given back once the key's event is done (it comes before this runs).
    setTimeout(releaseCatcher, 0);
  };
  const releaseCatcher = () => {
    const c = catcher;
    if (!c) return;
    c.value = "";
    if (document.activeElement !== c) return;
    const back = catcherBack;
    catcherBack = null;
    if (back instanceof HTMLElement && back !== document.body && back.isConnected) back.focus({ preventScroll: true });
    else c.blur();
  };
  for (const type of ["focus", "blur", "focusin", "focusout", "beforeinput", "input", "select"]) {
    window.addEventListener(
      type,
      (e) => {
        if (!catcher || e.target !== catcher) return;
        e.stopImmediatePropagation();
        // Nothing is ever typed into it.
        if (type === "beforeinput") e.preventDefault();
      },
      true,
    );
  }
  let fileDragAt = 0;
  const fileDrag = (e: DragEvent) => {
    if (!on || !Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === "drop") return;
    const t = Date.now();
    if (t - fileDragAt < 250) return;
    fileDragAt = t;
    post({ type: "edit-file", drag: true });
  };
  for (const type of ["dragenter", "dragover", "drop"]) window.addEventListener(type, fileDrag as EventListener, true);
  for (const type of ["keyup", "keypress", "paste", "wheel", "touchstart", "touchmove", "touchend", "dblclick", "auxclick"]) window.addEventListener(type, stop, true);
  // A right click on the slide opens the editor's menu, not the browser's: what is
  // under the pointer is selected first, as a click selects it (never typed in; in
  // the text being typed it stays as it is), then the page says where the click was
  // and the editor draws its menu there from what it selected. With Shift the
  // browser's own menu shows (spelling, Inspect).
  window.addEventListener(
    "contextmenu",
    (e) => {
      if (!on) return;
      e.stopImmediatePropagation();
      if (e.shiftKey) return;
      e.preventDefault();
      if (!e.isTrusted) return;
      // On one of several selected parts, the menu is for all of them.
      const member = group ? inGroup(partUnder(e.clientX, e.clientY, e.target)) : false;
      if (!member && !inSession(e.target) && leaveText()) pickUnder(e.clientX, e.clientY, e.target);
      lastMenuAt = { x: e.clientX, y: e.clientY };
      // The person's own right click: the page has the focus, which the editor asks for
      // before it opens a menu the page asked for.
      window.focus();
      // Where on the slide's canvas, too: what "Add here" places at.
      const cr = deckRoot()?.getBoundingClientRect();
      const cs = scaleNow();
      const canvas = cr ? { x: Math.round((e.clientX - cr.left) / cs), y: Math.round((e.clientY - cr.top) / cs) } : undefined;
      post({ type: "edit-hit", how: "context", slide: slideIndex(), rect: { x: e.clientX, y: e.clientY, w: 0, h: 0 }, vw: vw(), vh: vh(), mods, ...(canvas ? { canvas } : {}) });
    },
    true,
  );

  window.addEventListener(
    "focusout",
    (e) => {
      const s = session;
      if (!s || !inSession(e.target)) return;
      // The person moved to another part of the page: the caret is no longer theirs to
      // keep. (The page itself losing focus, to the editor's bar or another window,
      // or a root the slide removed, keeps it: they come back to where they were.)
      const next = (e as FocusEvent).relatedTarget;
      if (caretMemo && next instanceof Node && !s.root.contains(next)) caretMemo.focused = false;
      // Focus went to the editor's bar or elsewhere: save, keep the session.
      if (!s.blocked) commit(s);
    },
    true,
  );
  // Back in the page: the caret the slide moved meanwhile goes back where it was
  // (a click into the text places it after this, where the person clicked).
  window.addEventListener("focus", () => {
    const s = session;
    if (!s) return;
    // Back from the editor's menu: the text takes the focus again (the browser leaves
    // it on the page's body when the slide redrew it meanwhile).
    const active = document.activeElement;
    if (!restoreLater && !(caretMemo?.focused && (!active || active === document.body || !active.isConnected))) return;
    restoreLater = false;
    restoreCaret(s);
  });
  window.addEventListener("blur", () => {
    const s = session;
    if (s && !s.blocked) commit(s);
  });

  // No selection of the slide's words but in the text being typed: a Shift+click that
  // adds a part, or a box drawn over the slide, would otherwise drag the browser's own
  // selection across everything between.
  window.addEventListener(
    "selectstart",
    (e) => {
      if (!on) return;
      const t = e.target instanceof Element ? e.target : e.target instanceof Node ? e.target.parentElement : null;
      if (!t || inSession(t) || !deckRoot()?.contains(t)) return;
      e.preventDefault();
    },
    true,
  );
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
    window.addEventListener(
      type,
      (e) => {
        if (!on) return;
        e.stopImmediatePropagation();
        // With Shift outside the text being typed, a selection left on the slide would grow
        // to the press: it goes.
        if ((type === "pointerdown" || type === "mousedown") && e.isTrusted && (e as MouseEvent).shiftKey && !inSession(e.target)) {
          const sel = getSelection();
          const root = deckRoot();
          if (sel && sel.rangeCount > 0 && root && sel.anchorNode && root.contains(sel.anchorNode) && !inSession(sel.anchorNode)) sel.removeAllRanges();
        }
        // A press lets go of keys kept after a list key, and of what a change asked to
        // select once the slide shows it: the person went elsewhere, and their own
        // click decides what is selected.
        if (type === "pointerdown" && e.isTrusted) {
          listWait = null;
          want = null;
          wantBlock = null;
        }
        // Inside the text being edited the browser places the caret; elsewhere nothing
        // of the page reacts (no focus, no selection of other parts).
        if (!inSession(e.target)) e.preventDefault();
      },
      true,
    );
  }

  window.addEventListener(
    "pointermove",
    (e) => {
      if (!on) return;
      e.stopImmediatePropagation();
      if (session && inSession(e.target)) return setHover(null);
      const chart = layoutOn ? sizedAround(e.target instanceof Element ? e.target : null) : null;
      if (chart) return setHover(chart === sized?.el ? null : chart);
      const hit = textNear(e.clientX, e.clientY);
      const at = hit ? hit.node.parentElement : e.target instanceof Element ? e.target : null;
      const b = blocksOn || layoutOn ? blockAround(at) : null;
      const pe = b || !layoutOn ? null : partAround(at);
      const obj = b?.el ?? pe;
      const selected = b ? block?.el === b.el : !!pe && (part?.el === pe || inGroup(pe));
      // A part a click selects (not the selected one); in the selected part, its text.
      if (obj && !selected) return setHover(obj);
      if (!hit) return setHover(null);
      const what = editable(hit.node);
      setHover("owner" in what ? what.owner : null, true);
    },
    true,
  );

  /** A press elsewhere than the text being typed: that text is saved and let go
   *  first. False when it stays (its typing cannot be saved). */
  const leaveText = (): boolean => {
    const s = session;
    if (!s) return true;
    // Another text: this one is saved first; a text that cannot be saved stays.
    if (changed(s).length > 0 || s.inflight || s.blocked) {
      finish(s);
      if (session) return false;
    } else end(s);
    return true;
  };
  /** A part that is a picture: the picture itself, or a layer item holding one. */
  const isPicture = (el: Element): boolean => el.tagName === "IMG" || (el.children.length === 1 && el.firstElementChild?.tagName === "IMG");
  /** The layout's part under a press, as a click with Shift would add it: a part hidden
   *  by hand whole, else the part around the text or element there; null on an MDX
   *  block, a chart or empty slide (those are selected one at a time). */
  const partUnder = (x: number, y: number, target: EventTarget | null): HTMLElement | null => {
    if (!layoutOn) return null;
    const el = target instanceof Element ? target : null;
    const item = layerItemAround(el) ?? layerItemAround(document.elementFromPoint(x, y));
    if (item) return item;
    if (sizedAround(el)) return null;
    const under = document.elementFromPoint(x, y);
    const hiddenPart = under?.closest("[data-lst-hidden][data-lst-part]");
    if (hiddenPart instanceof HTMLElement && deckRoot()?.contains(hiddenPart)) return hiddenPart;
    const hit = textNear(x, y);
    const at = hit ? hit.node.parentElement : under;
    if (blockAround(at)) return null;
    return partAround(at);
  };
  /** Select what is under a press at (x, y), as a click selects it: a chart whole, a
   *  part hidden by hand whole, else the block or the layout's part around what is
   *  there (nothing on empty slide). Null when that was all (a chart, a hidden part);
   *  else the text under the press, and whether the part was selected before. */
  const pickUnder = (x: number, y: number, target: EventTarget | null, clicks = 1): { hit: { node: Text; offset: number } | null; figure: boolean; inObject: boolean; selected: boolean } | null => {
    staleClick = null;
    wantBlock = null;
    wantSized = null;
    const hadGroup = !!group;
    if (group) {
      stopGroupNudge();
      group = null;
      draw();
    }
    const el = target instanceof Element ? target : null;
    // A text box, picture or shape of the free layer is in front of everything: picked
    // first, and a text under the press counts only when it is the text box's own.
    const item = layoutOn ? (layerItemAround(el) ?? layerItemAround(document.elementFromPoint(x, y))) : null;
    if (item) {
      if (sized) unpickSized();
      const near = textNear(x, y);
      const own = near && item.contains(near.node) ? near : null;
      const was = part?.el === item;
      if (!was) {
        selectBlock(null, false);
        selectPart(item);
      }
      return { hit: own, figure: false, inObject: true, selected: was };
    }
    // A chart (a part sized by its props): picked whole, for its frame and Properties.
    const chart = layoutOn ? sizedAround(el) : null;
    if (chart) {
      if (sized?.el !== chart) pickSized(chart);
      // A double click on the picked chart asks for its data.
      else if (clicks >= 2) post({ type: "edit-hit", how: "open", seq: ++seq, slide: slideIndex() });
      return null;
    }
    // A press inside the picked chart's frame, off any text, keeps it picked.
    if (sized && onPickedFrame(el) && !textNear(x, y)) return null;
    if (sized) unpickSized();
    // A part hidden by hand is selected whole (to show it again), not typed in.
    const under = document.elementFromPoint(x, y);
    const hiddenPart = layoutOn ? under?.closest("[data-lst-hidden][data-lst-part]") : null;
    if (hiddenPart instanceof HTMLElement && deckRoot()?.contains(hiddenPart)) {
      selectBlock(null, false);
      selectPart(hiddenPart);
      return null;
    }
    const hit = textNear(x, y);
    // A big-number figure's count is drawn by the layout: the press selects its
    // part, whose bar takes the figure typed.
    const figure = !!hit && layoutOn && !!hit.node.parentElement?.closest("[data-lst-figure]");
    // The block around what was pressed: its text's, or the part itself (an image);
    // on a layout slide, the layout's part around it.
    const at = hit ? hit.node.parentElement : under;
    const b = blocksOn || layoutOn ? blockAround(at) : null;
    const pe = b || !layoutOn ? null : (partAround(at) ?? (hit ? null : itemBehindAt(x, y)));
    const selected = b ? block?.el === b.el : !!pe && part?.el === pe;
    if (!selected) {
      selectBlock(b);
      if (!b) selectPart(pe);
    }
    // Several were selected and the press is on none: the editor lets go of all.
    if (!b && !pe && hadGroup) post({ type: "edit-hit", how: "none", seq: ++seq, slide: slideIndex(), of: "part" });
    return { hit, figure, inObject: !!(b || pe), selected };
  };

  window.addEventListener(
    "click",
    (e) => {
      if (!on) return;
      e.stopImmediatePropagation();
      if (Date.now() < swallowUntil) {
        swallowUntil = 0;
        e.preventDefault();
        return;
      }
      if (inSession(e.target)) {
        // A double or triple click in the text being edited selects its word or all of
        // it, also where the browser would not (its first press was not in an editable text).
        const sx = session!;
        const hit = e.detail >= 2 ? textNear(e.clientX, e.clientY) : null;
        if (hit && sx.root.contains(hit.node)) {
          const text = sx.root.textContent ?? "";
          const at = charsBefore(sx.root, hit.node, hit.offset) ?? 0;
          const w = e.detail >= 3 ? { from: 0, to: text.length } : keys.word(text, at);
          placeChars(sx, { a: w.from, f: w.to }, true);
        }
        return;
      }
      e.preventDefault();
      if (!leaveText()) return;
      // Alt+click with a part selected: what is under it at that point.
      if (layoutOn && e.altKey && part && !group && !e.shiftKey && !e.ctrlKey && !e.metaKey && selectUnder(e.clientX, e.clientY)) return;
      // Shift, Ctrl or Cmd on a part of a layout: it joins the selection or leaves it,
      // as the editor decides; nothing changes here until it says.
      const add = layoutOn && (e.shiftKey || (mac ? e.metaKey : e.ctrlKey));
      const pa = add ? partUnder(e.clientX, e.clientY, e.target) : null;
      if (pa) {
        post({ type: "edit-hit", how: "pick", seq: ++seq, slide: slideIndex(), what: { kind: "part", part: pa.getAttribute("data-lst-part") }, rect: rectOf(boxOf(pa)), vw: vw(), vh: vh(), mods: { shift: e.shiftKey, alt: e.altKey, mod: mac ? e.metaKey : e.ctrlKey } });
        return;
      }
      const p = pickUnder(e.clientX, e.clientY, e.target, e.detail || 1);
      if (!p) return;
      // A double click on the selected picture (the layout's, or one of the layer) asks
      // for its crop, as a double click on a picked chart asks for its data.
      if (p.selected && (e.detail || 1) >= 2 && part && !group && isPicture(part.el)) {
        post({ type: "edit-hit", how: "open", seq: ++seq, slide: slideIndex() });
        return;
      }
      // Object first: a click selects the part; a click on the selected part's text,
      // or a double click, edits it (a code slide's text has no part: straight in).
      const how = keys.press({ inObject: p.inObject, selected: p.selected, onText: !!p.hit && !p.figure, clicks: e.detail || 1 });
      if (p.hit && !p.figure && how !== "select" && how !== "none") begin(p.hit, how);
    },
    true,
  );
  // Links and forms in the slide do nothing while editing.
  window.addEventListener(
    "submit",
    (e) => {
      if (on) e.preventDefault();
    },
    true,
  );

  observe();

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => announce(true), { once: true });
  else announce(true);
}

/** The functions the page shares with the editor (its key router, its click rule, the
 *  word, the snapping its Align shares the geometry of). */
export const EDIT_FRAME_KEYS: EditFrameKeys = { name: keyName, keeps: pageKeeps, press: pressIntent, word: wordAt, snap: snapBox, edges: snapEdges, spot: freeSpot, inside: placeOnCanvas, follow: followChange, reconcile: reconcileText, rebase: rebaseText, typed: typedOver, stampEntry: entryFromStamp, savedEntry: entryAfterSave, refusedKey: refusedKeyAction, opened: openedRange, policy: REFUSED_KEY, locks: LOCK_WORDS, surveyMax: SURVEY_MAX };

/** The edit code, ready to inline into a page (`<` escaped so it cannot end a script). */
export function editFrameSource(names: EditFrameNames): string {
  const esc = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
  return `(${editFrame.toString()})(${esc(names)}, { name: ${keyName.toString()}, keeps: ${pageKeeps.toString()}, press: ${pressIntent.toString()}, word: ${wordAt.toString()}, snap: ${snapBox.toString()}, edges: ${snapEdges.toString()}, spot: ${freeSpot.toString()}, inside: ${placeOnCanvas.toString()}, follow: ${followChange.toString()}, reconcile: ${reconcileText.toString()}, rebase: ${rebaseText.toString()}, typed: ${typedOver.toString()}, stampEntry: ${entryFromStamp.toString()}, savedEntry: ${entryAfterSave.toString()}, refusedKey: ${refusedKeyAction.toString()}, opened: ${openedRange.toString()}, policy: ${esc(REFUSED_KEY)}, locks: ${esc(LOCK_WORDS)}, surveyMax: ${esc(SURVEY_MAX)} })`;
}
