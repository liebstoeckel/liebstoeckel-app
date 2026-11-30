// The editor's toolbar layout and context menus, as data from the command registry:
// the docked bar's groups (the selection's primary group first), a right click on the
// slide (what is selected there, or the slide itself when nothing is) and on a slide
// in the rail. Each entry is a command with its title, keys, whether it is off (and
// why, in words), its pressed state or current value, and its choices; the dashboard
// (toolbar-model.ts, EditToolbar.tsx, EditContextMenu.tsx) and the dev shell (its
// docked bar and its context menu) draw them. Pure and browser-safe.

import { PRIMARY, command, commandView, selectionKind, selectionLevel, type CommandId, type CommandOption, type EditState, type SelectionKind } from "./commands";

/** A submenu of commands (not a command of its own): Insert, Shape, Text, Move, Order,
 *  Size, Arrange. */
export type MenuSubId = "menu.insert" | "menu.shape" | "menu.text" | "menu.move" | "menu.order" | "menu.size" | "menu.arrange";

export interface MenuItem {
  id: CommandId | MenuSubId;
  /** The entry's words: short ("Bold", "Delete"); the part is named once, in the menu's heading. */
  title: string;
  /** The command's whole title where the entry shortens it (for a tooltip). */
  hint?: string;
  /** A lucide icon name; each host draws its own. */
  icon: string;
  /** Key names as keys.ts writes them; only the keys that work where the menu is. */
  keys: readonly string[];
  /** Why it is off now, in words; null when it can be used. */
  disabled: string | null;
  pressed: boolean;
  /** Some of several selected parts have it, some do not. */
  mixed?: boolean;
  /** The current value (a colour, a size, an alignment). */
  value: string | null;
  /** A choice to make first (colour, size, alignment): a submenu of values. */
  options?: CommandOption[];
  /** A submenu of commands (Order, Move, Insert): its entries, each run on its own. */
  items?: MenuItem[];
  /** Run with this value (Size's "As the slide sets it"). */
  arg?: { value: string | null };
}

/** A run of entries between two separators; `row`: drawn as one row of icons (Cut,
 *  Copy, Paste, Duplicate), each with its name and key in its tooltip. */
export interface MenuSection {
  id: string;
  items: MenuItem[];
  row?: boolean;
}

// ---- the docked toolbar's groups ----

/** The toolbar's groups (after Undo, Redo and the host's Insert), in their usual order. */
export type BarGroupId = "slide" | "text" | "list" | "part" | "figure" | "block" | "picture" | "chart" | "shape" | "order" | "arrange" | "clipboard" | "assistant";

const BAR: ReadonlyArray<{ id: BarGroupId; ids: readonly CommandId[] }> = [
  // The slide itself, with nothing selected on it: its layout, a new slide.
  { id: "slide", ids: ["slide.layout", "slide.new"] },
  { id: "text", ids: ["bold", "italic", "underline", "strike", "link", "colour", "highlight", "size.down", "size", "size.up"] },
  { id: "list", ids: ["item.add", "item.up", "item.down", "item.otherColumn", "item.delete"] },
  { id: "part", ids: ["align", "hide", "reset", "part.free", "layer.putBack"] },
  { id: "figure", ids: ["figure"] },
  { id: "block", ids: ["block.up", "block.down", "block.delete"] },
  // Crop chooses what the frame shows (its drag is the focus): Focus alone is not offered.
  { id: "picture", ids: ["picture.replace", "picture.crop", "picture.fill", "picture.fit", "picture.description"] },
  { id: "chart", ids: ["chart.data"] },
  // A shape's look, and a text box's, picture's or shape's place in the order.
  { id: "shape", ids: ["layer.fill", "layer.outline", "layer.weight", "layer.corners"] },
  { id: "order", ids: ["layer.back", "layer.backward", "layer.forward", "layer.front"] },
  // Lining parts up: one menu (Align left ... Distribute vertically).
  { id: "arrange", ids: ["arrange"] },
  { id: "clipboard", ids: ["copy", "cut", "paste", "duplicate"] },
  { id: "assistant", ids: ["ask"] },
];

/** The toolbar's groups for a kind of selection: the groups of its primary commands
 *  first (in the primary group's order), then the rest in their usual order, "Ask the
 *  assistant" last. What does not fit goes under More from the end, so the primary
 *  group is the last to go. */
export function barLayout(kind: SelectionKind): Array<{ id: BarGroupId; ids: readonly CommandId[]; primary: boolean }> {
  const primary = PRIMARY[kind];
  const rank = (ids: readonly CommandId[]) => {
    const at = ids.map((id) => primary.indexOf(id)).filter((i) => i >= 0);
    return at.length ? Math.min(...at) : -1;
  };
  const groups = BAR.filter((g) => g.id !== "assistant").map((g) => ({ ...g, primary: rank(g.ids) >= 0 }));
  const first = groups.filter((g) => g.primary).sort((a, b) => rank(a.ids) - rank(b.ids));
  return [...first, ...groups.filter((g) => !g.primary), { ...BAR[BAR.length - 1]!, primary: false }];
}

// ---- the context menus ----

/** A menu entry of the layout: a command, or a submenu of entries. */
type Entry = CommandId | { sub: MenuSubId; title: string; icon: string; ids: readonly Entry[] };

const sub = (id: MenuSubId, title: string, icon: string, ids: readonly Entry[]): Entry => ({ sub: id, title, icon, ids });

/** Underline, strikethrough, a link and a highlight: on words being typed only. */
const TEXT_MORE = sub("menu.text", "Text", "type", ["underline", "strike", "link", "highlight"]);
const SIZE = sub("menu.size", "Size", "a-large-small", ["size.down", "size.up", "size"]);
const MOVE = sub("menu.move", "Move", "move", ["item.up", "item.down", "item.otherColumn", "block.up", "block.down"]);
const ORDER = sub("menu.order", "Order", "bring-to-front", ["layer.front", "layer.forward", "layer.backward", "layer.back"]);
/** Where the part sits: lined up on the slide, hidden, reset, placed freely or back in
 *  the layout; and what lies under it where the menu was opened (Alt+click), which only
 *  the slide's menu offers, since only it knows where the press was. */
const ARRANGE = sub("menu.arrange", "Arrange", "align-start-vertical", ["arrange", "hide", "reset", "part.free", "layer.putBack", "select.under"]);
const MANY_ARRANGE = sub("menu.arrange", "Arrange", "eye-off", ["hide", "reset"]);
const TEXT: readonly Entry[] = ["bold", "italic", TEXT_MORE, "colour", SIZE, "align"];
const SHAPE: readonly Entry[] = ["layer.fill", "layer.outline", "layer.weight", "layer.corners"];
const PICTURE: readonly Entry[] = ["picture.replace", "picture.crop", "picture.fill", "picture.fit", "picture.description"];
const CLIPBOARD: readonly CommandId[] = ["copy", "cut", "paste", "duplicate"];
const DELETE: readonly Entry[] = ["item.delete", "block.delete"];

/** A selection's menu, kind by kind: its primary commands first, then the clipboard's
 *  row, where the part sits, Delete, and "Ask the assistant" last. */
const MENUS: Readonly<Record<SelectionKind, { head: readonly Entry[]; tail: readonly Entry[] }>> = {
  none: { head: [], tail: [] },
  text: { head: [...TEXT, "figure", MOVE], tail: [ARRANGE, ...DELETE, "ask"] },
  item: { head: ["item.add", MOVE, ...TEXT, "figure"], tail: [ARRANGE, ...DELETE, "ask"] },
  picture: { head: [...PICTURE, ORDER], tail: [ARRANGE, ...DELETE, "ask"] },
  shape: { head: [...SHAPE, ORDER], tail: [ARRANGE, ...DELETE, "ask"] },
  textbox: { head: [...TEXT, ORDER], tail: [ARRANGE, ...DELETE, "ask"] },
  chart: { head: ["chart.data"], tail: [ARRANGE, ...DELETE, "ask"] },
  "free-chart": { head: ["chart.data", ORDER], tail: [ARRANGE, ...DELETE, "ask"] },
  "chart-frame": { head: [ORDER], tail: [ARRANGE, ...DELETE, "ask"] },
  block: { head: [MOVE], tail: [...DELETE, "ask"] },
  "many-text": { head: ["bold", "italic", "colour", SIZE, "align", "arrange"], tail: [MANY_ARRANGE, ...DELETE] },
  "many-mixed": { head: ["arrange"], tail: [MANY_ARRANGE, ...DELETE] },
};

/** What a slide's menu offers (a thumbnail, or the slide with nothing selected). */
const SLIDE: ReadonlyArray<{ id: string; ids: readonly Entry[] }> = [
  // On the slide itself (not a thumbnail): add here, where the menu was opened.
  { id: "insert", ids: [sub("menu.insert", "Insert", "plus", ["insert.text", "insert.picture", sub("menu.shape", "Shape", "square", ["insert.rect", "insert.ellipse", "insert.line", "insert.arrow"])]), "paste"] },
  { id: "slide", ids: ["slide.new", "slide.layout", "slide.duplicate", "slide.copy", "slide.paste", "slide.skip", sub("menu.move", "Move", "move", ["slide.moveUp", "slide.moveDown"])] },
  { id: "delete", ids: ["slide.delete"] },
  { id: "assistant", ids: ["slide.ask"] },
];

/** A menu line's words for commands whose titles name the part (the heading does). */
function label(id: CommandId, s: EditState, title: string): string {
  switch (id) {
    case "bold":
      return "Bold";
    case "italic":
      return "Italic";
    case "hide":
      return (s.many ? s.many.items.every((i) => i.current.hidden) : s.part?.current.hidden) ? "Show" : "Hide";
    case "reset":
      return "Reset to the layout";
    case "part.free":
      return "Place freely";
    case "layer.putBack":
      return "Back into the layout";
    case "item.add":
      return s.list?.index === null ? `Add a ${s.list.noun}` : `Add a ${s.list?.noun ?? "bullet"} after`;
    case "item.up":
    case "block.up":
      return "Move up";
    case "item.down":
    case "block.down":
      return "Move down";
    case "item.delete":
    case "block.delete":
      return s.many || s.part?.layer || (s.list && s.list.index !== null && !s.list.piece) || id === "block.delete" || (!s.part && s.sized) ? "Delete" : "Delete (hides it)";
    case "copy":
      return "Copy";
    case "cut":
      return "Cut";
    case "paste":
      return "Paste";
    case "duplicate":
      return "Duplicate";
    case "align":
      return "Align text";
    case "size.down":
      return "Smaller";
    case "size.up":
      return "Larger";
    case "size":
      return "As the slide sets it";
    case "picture.crop":
      return "Crop...";
    case "picture.fill":
      return "Fill the frame";
    case "picture.fit":
      return "Show the whole picture";
    case "picture.focus":
      return "Focus";
    case "picture.description":
      return "Description...";
    case "layer.forward":
      return "Bring forward";
    case "layer.backward":
      return "Send backward";
    case "layer.front":
      return "Bring to front";
    case "layer.back":
      return "Send to back";
    case "layer.weight":
      return "Weight";
    default: {
      const cut = title.indexOf(": ");
      return cut > 0 ? title.slice(0, cut) : title;
    }
  }
}

/** The one reason all of these entries are off for, or null. */
function oneReason(items: readonly MenuItem[]): string | null {
  const first = items[0]?.disabled ?? null;
  return first !== null && items.every((i) => i.disabled === first) ? first : null;
}

function entryItems(e: Entry, s: EditState, where: "slide" | "rail"): MenuItem[] {
  if (typeof e !== "string") {
    const items = e.ids.flatMap((x) => entryItems(x, s, where));
    // A submenu of one entry is that entry.
    if (items.length <= 1) return items;
    const size = e.sub === "menu.size" ? commandView("size", s) : null;
    return [{ id: e.sub, title: e.title, icon: e.icon, keys: [], disabled: oneReason(items), pressed: false, value: size?.value ?? null, ...(size && size.value ? { hint: size.title } : {}), items }];
  }
  const id = e;
  const v = commandView(id, s);
  if (!v.shown) return [];
  // Delete on a part that is no item only hides it, which Hide already offers: its key does that.
  if (id === "item.delete" && !s.many && !s.part?.layer && (!s.list || s.list.index === null || s.list.piece)) return [];
  // Fill and Fit are one toggle: the entry offers the other one.
  if ((id === "picture.fill" || id === "picture.fit") && v.pressed) return [];
  const c = command(id);
  // Size's own entry is its one choice, "As the slide sets it", in the Size submenu.
  const options = id === "size" ? undefined : c.options?.(s);
  // A rail key does nothing on the slide: the slide's menu does not show it.
  const keys = c.rail && where !== "rail" ? [] : c.keys;
  const title = label(id, s, v.title);
  return [{ id, title, ...(title !== v.title ? { hint: v.title } : {}), icon: c.icon, keys, disabled: v.disabled, pressed: v.pressed, ...(v.mixed ? { mixed: true } : {}), value: v.value, ...(options ? { options } : {}), ...(id === "size" ? { arg: { value: null } } : {}) }];
}

function sections(s: EditState, layout: ReadonlyArray<{ id: string; ids: readonly Entry[] }>, where: "slide" | "rail"): MenuSection[] {
  const out: MenuSection[] = [];
  for (const g of layout) {
    // Adding to the slide (and pasting onto it) is the slide's own menu, not a thumbnail's.
    if (g.id === "insert" && where === "rail") continue;
    const items = g.ids.flatMap((e) => entryItems(e, s, where));
    if (items.length > 0) out.push({ id: g.id, items });
  }
  return out;
}

/** The selection's menu: its kind's primary commands, the clipboard as one row, the rest. */
function selectionMenu(s: EditState): MenuSection[] {
  const m = MENUS[selectionKind(s)];
  const out = sections(s, [{ id: "primary", ids: m.head }], "slide");
  const clip = CLIPBOARD.flatMap((id) => entryItems(id, s, "slide"));
  // One copy command alone (Paste while typing) is a plain entry.
  if (clip.length > 0) out.push({ id: "clipboard", items: clip, ...(clip.length > 1 ? { row: true } : {}) });
  const rest = sections(s, [{ id: "rest", ids: m.tail.filter((e) => e !== "ask") }, { id: "assistant", ids: m.tail.filter((e) => e === "ask") }], "slide");
  return [...out, ...rest];
}

/**
 * The menu of a right click on the slide. With something selected (the part under
 * the pointer, which the right click selected first, or the text being typed): the
 * commands for it, its primary ones first, "Ask the assistant" last; what can never
 * apply to it is left out. With nothing selected: the slide's own commands, for the
 * slide in `s.rail` (the one on the stage).
 */
export function slideMenu(s: EditState): MenuSection[] {
  return selectionLevel(s) !== "none" ? selectionMenu(s) : sections(s, SLIDE, "slide");
}

/** The menu of a slide in the rail (its ⋯ button and a right click on it), for the
 *  slide in `s.rail`. */
export function railMenu(s: EditState): MenuSection[] {
  return sections(s, SLIDE, "rail");
}

/** What a docked bar offers for the selection, flat, in the toolbar's order: the
 *  selection's primary group first, "Ask the assistant" last. */
export function barMenu(s: EditState): MenuSection[] {
  const out: MenuSection[] = [];
  for (const g of barLayout(selectionKind(s))) {
    const items: MenuItem[] = [];
    for (const id of g.ids) {
      const v = commandView(id, s);
      if (!v.shown) continue;
      if (id === "item.delete" && !s.many && !s.part?.layer && (!s.list || s.list.index === null || s.list.piece)) continue;
      const c = command(id);
      const options = c.options?.(s);
      const title = v.title.indexOf(": ") > 0 && id !== "size" ? v.title.slice(0, v.title.indexOf(": ")) : v.title;
      items.push({ id, title, ...(title !== v.title ? { hint: v.title } : {}), icon: c.icon, keys: c.rail ? [] : c.keys, disabled: v.disabled, pressed: v.pressed, ...(v.mixed ? { mixed: true } : {}), value: v.value, ...(options ? { options } : {}) });
    }
    if (items.length > 0) out.push({ id: g.id, items });
  }
  return out;
}

/** What the menu is for, in plain words, once over its entries: "Bullet 3",
 *  "Picture", "2 parts", "Slide 4". */
export function menuHeading(s: EditState): string {
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  const plain = (noun: string) => cap(noun.replace(/^the /, ""));
  if (s.many) return `${s.many.items.length} parts`;
  if (s.part) return plain(s.part.noun);
  if (s.picture) return "Picture";
  if (s.sized) return "Chart";
  if (s.block) return plain(s.block.noun);
  if (s.text) return "Text";
  return s.rail ? `Slide ${s.rail.index + 1}` : "Slide";
}

/** The ids of a menu in order, a submenu's entries in its place (not the submenu). */
export function menuIds(m: MenuSection[]): CommandId[] {
  const flat = (i: MenuItem): CommandId[] => (i.items ? i.items.flatMap(flat) : [i.id as CommandId]);
  return m.flatMap((g) => g.items.flatMap(flat));
}

/** How many lines a menu takes at its top level: a row of icons is one. */
export function menuRows(m: MenuSection[]): number {
  return m.reduce((n, g) => n + (g.row ? 1 : g.items.length), 0);
}
