// The edit code that runs in a deck's page, beside deck code: in Edit mode a click
// on a text of the slide makes it editable in place, and what the person types goes
// to the editor around the page (the dashboard hosted, the dev shell locally) as a
// request to change the source. The editor checks every request against the file
// and answers; this side only keeps the person's text safe until it is saved:
//
// - commits after a short pause in typing (300 ms), on Enter, Esc and when the
//   page loses focus;
// - keeps what was typed when the slide re-renders under it (an outside change
//   rewrote the text node, or replaced it: it is found again by its stamp or its
//   text), and says so when it cannot;
// - after a refusal keeps the text and waits for the next keystroke (or, when the
//   slide was only behind, for the slide to catch up) before trying again.
//
// While Edit mode is on, deck code gets no clicks or keys (they are stopped before
// it sees them, links do not navigate), so typing never turns a slide.
//
// Self-contained: serialized with toString() into hosted pages, and called as it is
// by the dev drawer. No imports, nothing from the module around it.

export interface EditFrameNames {
  /** `source` of messages from the page to its parent. */
  preview: string;
  /** `source` of messages from the parent to the page. */
  editor: string;
}

export function editFrame(cfg: EditFrameNames): void {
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
    /** For text matched by value: which of the equal texts on the slide. */
    nth?: number;
    of?: number;
    /** The slide's text had no-break spaces of its own: keep the ones in it. */
    nbsp?: boolean;
  }
  interface Session {
    id: number;
    kind: "stamp" | "literal";
    root: HTMLElement;
    tracked: Tracked[];
    marks: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    inflight: { seq: number; sent: Map<Tracked, string>; endAfter: boolean } | null;
    /** A refusal or an outside change: wait for the person (or the slide) first. */
    blocked: "refused" | "stale" | "changed" | "broken" | null;
    /** Run once the pending text is saved (a mark asked for while typing). */
    queued: (() => void) | null;
    endAfter: boolean;
    /** The root held exactly one text node: it is that text, whatever the browser does. */
    single: boolean;
    /** Text in the root that is not the source's (inline code): typing there is refused. */
    others: Map<Text, string>;
  }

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

  let on = false;
  /** The editor offers block actions (it said so with Edit mode): select blocks then. */
  let blocksOn = false;
  let seq = 0;
  let session: Session | null = null;
  let pendingBegin: { seq: number; owner: HTMLElement; tracked: Tracked[]; kind: "stamp" | "literal"; caret: { node: Text; offset: number } } | null = null;
  /** A click the editor found ahead of the slide (its stamps were behind the file):
   *  asked again once the slide caught up, for a moment. */
  let staleClick: { caret: { node: Text; offset: number }; until: number } | null = null;
  let lastSel: { node: Text; start: number; end: number } | null = null;
  let hovered: Element | null = null;
  /** The block the person selected (the one around the text they edit, or a part
   *  without text they clicked), and a block to select once the slide shows it. */
  let block: { el: Element; target: { kind: "block" | "item"; file: string; from: number; to: number } } | null = null;
  let wantBlock: { file: string; from: number; to: number; kind: "block" | "item"; until: number } | null = null;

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
    "[data-lst-edit-hover]{outline:2px dashed rgba(200,169,106,.85)!important;outline-offset:3px!important;cursor:text!important}" +
    "[data-lst-editing]{outline:2px solid #c8a96a!important;outline-offset:3px!important;box-shadow:0 0 0 5px rgba(0,0,0,.35)!important;cursor:text!important;caret-color:currentColor}" +
    "[data-lst-edit-on] [data-deck-root]{cursor:default}" +
    "[data-lst-block]{outline:1px solid rgba(200,169,106,.55)!important;outline-offset:7px!important}";
  const mountStyle = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  const setHover = (el: Element | null) => {
    if (hovered === el) return;
    hovered?.removeAttribute("data-lst-edit-hover");
    hovered = el;
    hovered?.setAttribute("data-lst-edit-hover", "");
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
    if (!node || node.nodeType !== 3 || !(node as Text).data.trim()) return null;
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
    const texts = textChildren(host).filter((t) => t.data.trim());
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
  const editable = (node: Text): { owner: HTMLElement; tracked: Tracked[]; kind: "stamp" | "literal"; target: Record<string, unknown> } | { miss: "code" | "mixed" } => {
    const root = deckRoot();
    const parentEl = node.parentElement;
    if (!root || !parentEl || !root.contains(parentEl) || inCode(parentEl) || !(parentEl instanceof HTMLElement)) return { miss: "code" };
    const st = stampOf(node);
    if (st) {
      const owner = st.owner as HTMLElement;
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
      const e = st.entry;
      return { owner, tracked, kind: "stamp", target: { kind: "stamp", file: e.file, from: e.from, to: e.to, exact: e.exact, original: e.exact ? node.data.replace(/\u00a0/g, " ") : node.data } };
    }
    if (parentEl.childNodes.length !== 1 || /[\n\r]/.test(node.data.trim())) return { miss: parentEl.closest("[data-lst-t]") ? "mixed" : "code" };
    const leaves = equalLeaves(node.data);
    const nth = Math.max(0, leaves.indexOf(node));
    const text = node.data.replace(/\u00a0/g, " ");
    const t: Tracked = { node, owner: parentEl, index: 0, entry: null, original: text, latest: node.data, nth, of: leaves.length, nbsp: false };
    return { owner: parentEl, tracked: [t], kind: "literal", target: { kind: "literal", original: text, nth, of: leaves.length } };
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
    if (!blocksOn && b) return;
    if (block?.el !== b?.el) block?.el.removeAttribute("data-lst-block");
    block = b;
    b?.el.setAttribute("data-lst-block", "");
    if (!tell) return;
    if (!b) return post({ type: "edit-block", slide: slideIndex(), block: null });
    post({ type: "edit-block", slide: slideIndex(), block: b.target, tag: tagOf(b), rect: rectOf(b.el.getBoundingClientRect()), vw: vw(), vh: vh() });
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
      if (el.getAttribute(attr) === `${w.file}#${w.from}-${w.to}` && el !== block?.el) {
        selectBlock(blockOf(el));
        return;
      }
    }
  };

  // ---- a session: one element being edited ----

  /** What the person typed as the source should get it: a browser puts no-break
   *  spaces into edited text to keep typed spaces visible. */
  const typed = (t: Tracked) => (t.nbsp ? t.latest : t.latest.replace(/\u00a0/g, " "));
  const sameText = (t: Tracked, a: string, b: string) => (t.nbsp ? a === b : a.replace(/\u00a0/g, " ") === b.replace(/\u00a0/g, " "));
  const changed = (s: Session) => s.tracked.filter((t) => typed(t) !== t.original);
  const targetOf = (t: Tracked) =>
    t.entry ? { kind: "stamp", file: t.entry.file, from: t.entry.from, to: t.entry.to, exact: t.entry.exact, original: t.original } : { kind: "literal", original: t.original, nth: t.nth ?? 0, of: t.of ?? 1 };

  const sendCommit = (s: Session, list: Tracked[], op?: Record<string, unknown>, endAfter = false) => {
    if (s.timer) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    const sent = new Map<Tracked, string>();
    for (const t of list) sent.set(t, typed(t));
    const id = ++seq;
    s.inflight = { seq: id, sent, endAfter };
    post({ type: "edit-commit", seq: id, session: s.id, slide: slideIndex(), commit: { changes: list.map((t) => ({ target: targetOf(t), now: typed(t) })), ...(op ? { op } : {}) } });
  };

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
      if (session === s && !s.blocked) commit(s);
    }, 300);
  };

  const end = (s: Session) => {
    if (s.timer) clearTimeout(s.timer);
    s.root.removeAttribute("contenteditable");
    s.root.removeAttribute("data-lst-editing");
    if (session === s) session = null;
    lastSel = null;
    post({ type: "edit-end", session: s.id });
  };

  /** Stop editing: save what is there first; a text that cannot be saved keeps
   *  the session open (the editor says why). */
  const finish = (s: Session) => {
    if (changed(s).length === 0 && !s.inflight) return end(s);
    if (s.blocked) {
      post({ type: "edit-miss", slide: slideIndex(), rect: rectOf(s.root.getBoundingClientRect()), vw: vw(), vh: vh(), why: "mixed" });
      return;
    }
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

  const start = (b: NonNullable<typeof pendingBegin>, marks: boolean) => {
    const root = b.owner;
    if (!root.isConnected) return;
    root.setAttribute("contenteditable", "plaintext-only");
    if (root.getAttribute("contenteditable") !== "plaintext-only" || (root as HTMLElement).contentEditable !== "plaintext-only") root.setAttribute("contenteditable", "true");
    root.setAttribute("data-lst-editing", "");
    const single = b.tracked.length === 1 && root.childNodes.length === 1 && root.firstChild === b.tracked[0]!.node;
    const others = new Map<Text, string>();
    const known = new Set<Node>(b.tracked.map((t) => t.node));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) if (!known.has(n)) others.set(n, n.data);
    session = { id: b.seq, kind: b.kind, root, tracked: b.tracked, marks, timer: null, inflight: null, blocked: null, queued: null, endAfter: false, single, others };
    root.focus({ preventScroll: true });
    placeCaret(b.caret.node, b.caret.offset);
    report();
  };

  /** Ask the editor whether this text can be changed (it answers edit-allow). */
  const begin = (hit: { node: Text; offset: number }) => {
    const what = editable(hit.node);
    if ("miss" in what) {
      const r = hit.node.parentElement?.getBoundingClientRect();
      if (r) post({ type: "edit-miss", slide: slideIndex(), rect: rectOf(r), vw: vw(), vh: vh(), why: what.miss });
      return;
    }
    const id = ++seq;
    pendingBegin = { seq: id, owner: what.owner, tracked: what.tracked, kind: what.kind, caret: hit };
    post({ type: "edit-begin", seq: id, slide: slideIndex(), target: what.target, rect: rectOf(what.owner.getBoundingClientRect()), vw: vw(), vh: vh() });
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
    const leaves = equalLeaves(t.original);
    const again = leaves.length === (t.of ?? 1) ? leaves[t.nth ?? 0] : leaves.length === 1 ? leaves[0] : undefined;
    if (!again) return false;
    t.node = again;
    t.owner = again.parentElement!;
    return true;
  };

  const caretIn = (node: Text): number | null => {
    const sel = getSelection();
    return sel && sel.anchorNode === node ? sel.anchorOffset : null;
  };

  const unsaved = (s: Session, t: Tracked) => typed(t) !== t.original && s.inflight?.sent.get(t) !== typed(t);
  const onMutations = (records: MutationRecord[]) => {
    // React may reuse an element for the moved block's new place (list items): look
    // for the wanted range on every change, not only once the old one is gone.
    if (on && wantBlock) trySelectBlock();
    else if (block && !block.el.isConnected && !wantBlock) selectBlock(null);
    const s = session;
    if (!s && staleClick && on) {
      const c = staleClick;
      if (Date.now() > c.until || !c.caret.node.isConnected) staleClick = null;
      else if (records.some((r) => r.type === "attributes" && r.attributeName === "data-lst-t" && r.target === c.caret.node.parentElement)) {
        staleClick = null;
        begin(c.caret);
      }
      return;
    }
    if (!s || typing || composing) return;
    // The slide moved on (another slide, a reload) with nothing left to save: done.
    if (!s.root.isConnected && !s.tracked.some((t) => unsaved(s, t)) && !s.inflight) {
      end(s);
      return;
    }
    let stampsMoved = false;
    for (const r of records) if (r.type === "attributes" && r.attributeName === "data-lst-t") stampsMoved = true;
    let rootMoved = false;
    for (const t of s.tracked) {
      if (!t.node.isConnected) {
        if (!relocate(s, t)) {
          if (!unsaved(s, t)) continue;
          // The text is gone from the page: say what it was, so it is not lost.
          post({ type: "edit-miss", slide: slideIndex(), rect: rectOf(s.root.getBoundingClientRect()), vw: vw(), vh: vh(), why: "lost", text: t.latest.slice(0, 4000) });
          s.blocked = "broken";
          continue;
        }
        rootMoved = true;
      }
      const shown = t.node.data;
      if (sameText(t, shown, t.latest)) continue;
      // Nothing of the person's is waiting to be saved here: the slide's new text
      // (an undo, someone else's edit) is simply the text now.
      if (!unsaved(s, t) && !s.inflight) {
        t.original = shown.replace(/\u00a0/g, t.nbsp ? "\u00a0" : " ");
        t.latest = shown;
        continue;
      }
      // The slide wrote this text. Our own saved text arriving late, or older: put
      // the person's text back. Someone else's: it is the source's text now.
      const caret = caretIn(t.node);
      const sentNow = s.inflight?.sent.get(t);
      const ours = sameText(t, shown, t.original) || (sentNow !== undefined && sameText(t, shown, sentNow));
      if (!ours) {
        t.original = shown;
        s.blocked = "changed";
        post({ type: "edit-miss", slide: slideIndex(), rect: rectOf(s.root.getBoundingClientRect()), vw: vw(), vh: vh(), why: "changed" });
      }
      t.node.data = t.latest;
      if (caret !== null) placeCaret(t.node, caret);
    }
    if (rootMoved) {
      const owner = s.tracked[0]?.owner.closest("[data-lst-t]") ?? s.tracked[0]?.owner;
      if (owner instanceof HTMLElement && owner !== s.root) {
        s.root.removeAttribute("contenteditable");
        s.root.removeAttribute("data-lst-editing");
        s.root = owner;
        owner.setAttribute("contenteditable", "plaintext-only");
        owner.setAttribute("data-lst-editing", "");
      }
    }
    // Fresh stamps once nothing is in flight: the build's offsets are the truth.
    if (stampsMoved && !s.inflight) {
      for (const t of s.tracked) {
        const st = t.node.isConnected ? stampOf(t.node) : null;
        if (st && typed(t) === t.original) t.entry = st.entry;
        else if (st && st.entry.from === t.entry?.from) t.entry = { ...st.entry, to: st.entry.from + t.original.length };
      }
      if (s.blocked === "stale") {
        s.blocked = null;
        schedule(s);
      }
    }
  };
  const observer = new MutationObserver(onMutations);
  const observe = () => observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-lst-t", "data-lst-b", "data-lst-i"] });

  // ---- the selection, for the editor's bar ----

  let reportQueued = false;
  const report = () => {
    if (reportQueued) return;
    reportQueued = true;
    requestAnimationFrame(() => {
      reportQueued = false;
      const s = session;
      const sel = getSelection();
      if (!s || !sel || sel.rangeCount === 0 || !sel.anchorNode || !s.root.contains(sel.anchorNode)) return;
      const range = sel.getRangeAt(0);
      const t = s.tracked.find((x) => x.node === sel.anchorNode);
      const sameNode = !!t && sel.anchorNode === sel.focusNode;
      const a = Math.min(sel.anchorOffset, sel.focusOffset);
      const b = Math.max(sel.anchorOffset, sel.focusOffset);
      lastSel = t && sameNode ? { node: t.node, start: a, end: b } : null;
      const marks = { bold: false, italic: false, strike: false, link: false, tone: null as string | null, size: null as string | null };
      for (let el: Element | null = (sel.anchorNode as Node).parentElement; el && el !== deckRoot(); el = el.parentElement) {
        const tag = el.tagName;
        if (tag === "STRONG" || tag === "B") marks.bold = true;
        else if (tag === "EM" || tag === "I") marks.italic = true;
        else if (tag === "DEL" || tag === "S") marks.strike = true;
        else if (tag === "A") marks.link = true;
        marks.tone ??= el.getAttribute("data-text-tone");
        marks.size ??= el.getAttribute("data-text-size");
      }
      const box = range.collapsed ? s.root.getBoundingClientRect() : range.getBoundingClientRect();
      const whole = !!lastSel && lastSel.start === 0 && lastSel.end === lastSel.node.data.length && lastSel.end > 0;
      post({ type: "edit-select", session: s.id, rect: rectOf(box), vw: vw(), vh: vh(), marks, range: !!lastSel && b > a, whole: whole || (!!lastSel && a === b && !!t && t.node.parentElement !== s.root) });
    });
  };

  /** A mark from the bar (or a shortcut) on the selection. */
  const format = (action: { wrap?: Record<string, unknown>; unwrap?: string; restyle?: string; value?: string }) => {
    const s = session;
    if (!s || !s.marks || s.inflight || s.blocked === "broken") return;
    const sel = lastSel;
    const t = sel ? s.tracked.find((x) => x.node === sel.node) : undefined;
    if (!sel || !t) return;
    const others = changed(s).filter((x) => x !== t);
    if (action.wrap) {
      if (sel.end <= sel.start) return;
      sendCommit(s, [t, ...others], { op: "wrap", a: sel.start, b: sel.end, with: action.wrap }, true);
      return;
    }
    // Removing a mark or setting a colour on the whole text: its typing saved first.
    if (typed(t) !== t.original) {
      s.queued = () => format(action);
      commit(s);
      return;
    }
    const partial = sel.end > sel.start && (sel.start > 0 || sel.end < typed(t).length);
    if (action.restyle && partial) {
      sendCommit(s, [t, ...others], { op: "wrap", a: sel.start, b: sel.end, with: { kind: "text", attr: action.restyle, value: action.value } }, true);
      return;
    }
    const op = action.unwrap ? { op: "unwrap", mark: action.unwrap } : { op: "restyle", attr: action.restyle, value: action.value };
    sendCommit(s, [t, ...others], op, true);
  };

  // ---- messages from the editor ----

  window.addEventListener("message", (e) => {
    if (e.source !== parent) return;
    const d = e.data as { source?: unknown; type?: unknown; on?: unknown; seq?: unknown; ok?: unknown; marks?: unknown; code?: unknown; shifts?: unknown; action?: unknown } | null;
    if (!d || d.source !== cfg.editor || typeof d.type !== "string") return;
    if (d.type === "edit-mode") {
      on = d.on === true;
      blocksOn = on && (d as { blocks?: unknown }).blocks === true;
      if (on) {
        mountStyle();
        document.documentElement.setAttribute("data-lst-edit-on", "");
      } else {
        document.documentElement.removeAttribute("data-lst-edit-on");
        setHover(null);
        pendingBegin = null;
        wantBlock = null;
        selectBlock(null, false);
        if (session) finish(session);
      }
    } else if (d.type === "edit-allow") {
      const b = pendingBegin;
      if (!b || b.seq !== d.seq) return;
      pendingBegin = null;
      if (d.ok === true && on && !session) start(b, d.marks === true);
      else if (d.code === "stale" && on && !session) staleClick = { caret: b.caret, until: Date.now() + 3000 };
    } else if (d.type === "edit-result") {
      const s = session;
      if (!s || !s.inflight || s.inflight.seq !== d.seq) return;
      const done = s.inflight;
      s.inflight = null;
      if (d.ok === true) {
        for (const [t, v] of done.sent) t.original = v;
        // The saved change moved what comes after it in the file, and the end of the
        // texts it changed.
        const shifts = Array.isArray(d.shifts) ? (d.shifts as unknown[]).filter((x): x is number[] => Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === "number")) : [];
        for (const t of s.tracked) {
          if (!t.entry) continue;
          let { from, to } = t.entry;
          for (const [sf, st, len] of shifts) {
            const delta = len! - (st! - sf!);
            if (done.sent.has(t) && sf! >= t.entry.from && st! <= t.entry.to) to += delta;
            else if (t.entry.from >= st!) {
              from += delta;
              to += delta;
            }
          }
          t.entry = { ...t.entry, from, to };
        }
        s.blocked = null;
        const q = s.queued;
        s.queued = null;
        if (done.endAfter || s.endAfter) {
          s.endAfter = false;
          if (changed(s).length === 0) return end(s);
          return commit(s, true);
        }
        if (q) return q();
        if (changed(s).length > 0) schedule(s);
      } else {
        s.blocked = d.code === "stale" ? "stale" : "refused";
        s.queued = null;
        s.endAfter = false;
      }
    } else if (d.type === "edit-format" && d.action && typeof d.action === "object") {
      format(d.action as Parameters<typeof format>[0]);
    } else if (d.type === "edit-stop") {
      pendingBegin = null;
      if (session) finish(session);
    } else if (d.type === "edit-select-block") {
      const w = d as { file?: unknown; from?: unknown; to?: unknown; kind?: unknown };
      if (typeof w.file !== "string" || typeof w.from !== "number" || typeof w.to !== "number" || (w.kind !== "block" && w.kind !== "item")) return;
      wantBlock = { file: w.file, from: w.from, to: w.to, kind: w.kind, until: Date.now() + 6000 };
      // The old selection goes; the moved block is selected (and reported) where it lands.
      selectBlock(null, false);
      trySelectBlock();
    } else if (d.type === "edit-unselect-block") {
      wantBlock = null;
      selectBlock(null, false);
    }
  });

  // ---- the person's input ----

  const inSession = (n: EventTarget | null) => !!session && n instanceof Node && session.root.contains(n);
  const stop = (e: Event) => {
    if (!on) return;
    e.stopImmediatePropagation();
  };

  /** The browser is applying the person's input (between beforeinput and input),
   *  or an input method is composing: the page's own mutations are typing then. */
  let typing = false;
  let composing = false;
  window.addEventListener(
    "beforeinput",
    (e) => {
      if (!on) return;
      e.stopImmediatePropagation();
      if (inSession(e.target)) typing = true;
    },
    true,
  );
  window.addEventListener("compositionstart", () => (composing = true), true);
  window.addEventListener(
    "compositionend",
    (e) => {
      composing = false;
      if (session && inSession(e.target)) schedule(session);
    },
    true,
  );

  /** Read what the page shows into the session. A root that held one text node
   *  keeps one: the browser may replace or remove it while the person types (a
   *  line break element after deleting everything, a new node after retyping). */
  const readTyped = (s: Session): boolean => {
    if (s.single) {
      const t = s.tracked[0]!;
      const now = (s.root.textContent ?? "");
      const kids = Array.from(s.root.childNodes);
      if (kids.length !== 1 || kids[0] !== t.node) {
        // One text node again, the caret kept where it was.
        const caret = getSelection()?.anchorOffset ?? now.length;
        for (const k of kids) if (k !== t.node) k.remove();
        if (!t.node.isConnected || t.node.parentNode !== s.root) s.root.appendChild(t.node);
        t.node.data = now;
        placeCaret(t.node, Math.min(caret, now.length));
      }
      t.latest = now;
      return true;
    }
    // Several text nodes (prose with marks): typing that removed one, or made a
    // new one, or went into text that is not the source's crossed formatting.
    for (const t of s.tracked) if (!t.node.isConnected || !s.root.contains(t.node)) return false;
    for (const [n, v] of s.others) if (!n.isConnected || n.data !== v) return false;
    const known = new Set<Node>([...s.tracked.map((t) => t.node), ...s.others.keys()]);
    const walker = document.createTreeWalker(s.root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!known.has(n) && (n as Text).data.length > 0) return false;
    for (const t of s.tracked) t.latest = t.node.data;
    return true;
  };

  document.addEventListener(
    "input",
    (e) => {
      typing = false;
      const s = session;
      if (!s || !inSession(e.target)) return;
      if (!readTyped(s)) {
        if (s.blocked !== "broken") post({ type: "edit-miss", slide: slideIndex(), rect: rectOf(s.root.getBoundingClientRect()), vw: vw(), vh: vh(), why: "mixed" });
        s.blocked = "broken";
        return;
      }
      if (s.blocked) s.blocked = null;
      if (!composing) schedule(s);
      report();
    },
    true,
  );

  document.addEventListener("selectionchange", () => {
    if (session) report();
  });

  window.addEventListener(
    "keydown",
    (e) => {
      // Keys the editor sends the deck (its previous and next buttons) are not typing.
      if (!on || !e.isTrusted) return;
      e.stopImmediatePropagation();
      const s = session;
      const mod = e.ctrlKey || e.metaKey;
      if (!s) {
        if (e.key === "Escape" && block) selectBlock(null);
        else if (e.key === "Escape") post({ type: "edit-end", session: 0 });
        else if (mod && !e.altKey && (e.key === "z" || e.key === "Z" || e.key === "y")) {
          e.preventDefault();
          post({ type: "edit-undo", redo: e.key === "y" || e.shiftKey });
        }
        return;
      }
      if (!inSession(e.target) && !inSession(document.activeElement)) return;
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault();
        if (s.blocked === "changed" || s.blocked === "refused" || s.blocked === "stale") s.blocked = null;
        finish(s);
        return;
      }
      if (mod && !e.altKey && (e.key === "z" || e.key === "Z" || e.key === "y")) {
        // Typing not saved yet is the browser's to undo; saved edits are the editor's.
        if (changed(s).length > 0 || s.inflight) return;
        e.preventDefault();
        end(s);
        post({ type: "edit-undo", redo: e.key === "y" || e.shiftKey });
        return;
      }
      if (mod && !e.altKey && (e.key === "b" || e.key === "i")) {
        e.preventDefault();
        format({ wrap: { kind: "format", format: e.key === "b" ? "bold" : "italic" } });
      }
    },
    true,
  );
  for (const type of ["keyup", "keypress", "paste", "cut", "copy", "wheel", "touchstart", "touchmove", "touchend", "dblclick", "auxclick", "contextmenu"]) window.addEventListener(type, stop, true);

  window.addEventListener(
    "focusout",
    (e) => {
      const s = session;
      if (!s || !inSession(e.target)) return;
      // Focus went to the editor's bar or elsewhere: save, keep the session.
      if (!s.blocked) commit(s);
    },
    true,
  );
  window.addEventListener("blur", () => {
    const s = session;
    if (s && !s.blocked) commit(s);
  });

  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
    window.addEventListener(
      type,
      (e) => {
        if (!on) return;
        e.stopImmediatePropagation();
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
      const hit = textNear(e.clientX, e.clientY);
      if (!hit) return setHover(null);
      const what = editable(hit.node);
      setHover("owner" in what ? what.owner : null);
    },
    true,
  );

  window.addEventListener(
    "click",
    (e) => {
      if (!on) return;
      e.stopImmediatePropagation();
      if (inSession(e.target)) return;
      e.preventDefault();
      const s = session;
      if (s) {
        // Another text: this one is saved first; a text that cannot be saved stays.
        if (changed(s).length > 0 || s.inflight || s.blocked) {
          finish(s);
          if (session) return;
        } else end(s);
      }
      staleClick = null;
      wantBlock = null;
      const hit = textNear(e.clientX, e.clientY);
      if (hit) begin(hit);
      // The block around what was clicked: its text's, or the part itself (an image).
      selectBlock(blockAround(hit ? hit.node.parentElement : document.elementFromPoint(e.clientX, e.clientY)));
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

  const announce = () => {
    const root = document.querySelector("[data-brand]") ?? document.documentElement;
    const cs = getComputedStyle(root);
    const tones: Record<string, string> = {};
    for (const t of ["text", "muted", "primary", "accent", "accent2"]) {
      const v = cs.getPropertyValue(`--brand-${t}`).trim();
      if (v) tones[t] = v;
    }
    post({ type: "edit-ready", tones });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", announce, { once: true });
  else announce();
}

/** The edit code, ready to inline into a page (`<` escaped so it cannot end a script). */
export function editFrameSource(names: EditFrameNames): string {
  return `(${editFrame.toString()})(${JSON.stringify(names).replace(/</g, "\\u003c")})`;
}
