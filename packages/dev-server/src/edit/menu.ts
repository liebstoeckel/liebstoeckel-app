// The editor's context menus, as data from the command registry: a right click on
// the slide (what is selected there, or the slide itself when nothing is) and on a
// slide in the rail. Each entry is a command with its title, keys, whether it is off
// (and why, in words), its pressed state or current value, and its choices;
// the dashboard (EditContextMenu.tsx) and the dev shell (its context menu and its
// docked bar) draw them. Pure and
// browser-safe.

import { command, commandView, selectionLevel, type CommandId, type CommandOption, type EditState } from "./commands";

export interface MenuItem {
  id: CommandId;
  /** The entry's words: the command's title, as short as a menu line takes it. */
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
  /** A choice to make first (colour, size, alignment): a submenu. */
  options?: CommandOption[];
}

/** A run of entries between two separators. */
export interface MenuSection {
  id: "text" | "part" | "list" | "block" | "picture" | "layer" | "arrange" | "insert" | "clipboard" | "slide" | "delete" | "assistant";
  items: MenuItem[];
}

/** What a selection's menu offers, in the toolbar's order. */
const SELECTION: ReadonlyArray<{ id: MenuSection["id"]; ids: readonly CommandId[] }> = [
  { id: "text", ids: ["bold", "italic", "underline", "strike", "link", "colour", "highlight", "size.down", "size.up"] },
  { id: "list", ids: ["item.add", "item.up", "item.down", "item.otherColumn", "item.delete"] },
  { id: "part", ids: ["align", "hide", "reset", "part.free", "figure"] },
  { id: "block", ids: ["block.up", "block.down", "block.delete"] },
  { id: "picture", ids: ["picture.replace", "picture.fill", "picture.fit", "picture.focus", "picture.description"] },
  { id: "layer", ids: ["layer.putBack", "layer.fill", "layer.outline", "layer.weight", "layer.corners", "layer.forward", "layer.backward", "layer.front", "layer.back", "select.under"] },
  { id: "arrange", ids: ["arrange"] },
  { id: "clipboard", ids: ["copy", "cut", "paste", "duplicate"] },
  { id: "assistant", ids: ["ask"] },
];

/** What a slide's menu offers (a thumbnail, or the slide with nothing selected). */
const SLIDE: ReadonlyArray<{ id: MenuSection["id"]; ids: readonly CommandId[] }> = [
  // On the slide itself (not a thumbnail): add here, where the menu was opened.
  { id: "insert", ids: ["insert.text", "insert.picture", "insert.rect", "insert.ellipse", "insert.line", "insert.arrow", "paste"] },
  { id: "slide", ids: ["slide.new", "slide.layout", "slide.duplicate", "slide.copy", "slide.paste", "slide.skip", "slide.moveUp", "slide.moveDown"] },
  { id: "delete", ids: ["slide.delete"] },
  { id: "assistant", ids: ["slide.ask"] },
];

/** A menu line: a title's first clause ("Hide bullet 2: it stays in the slide..."
 *  is "Hide bullet 2"); Reset says what it does in two words. */
function short(id: CommandId, title: string): string {
  if (id === "reset") return "Reset to the layout";
  const cut = title.indexOf(": ");
  return cut > 0 ? title.slice(0, cut) : title;
}

function sections(s: EditState, layout: typeof SELECTION, where: "slide" | "rail"): MenuSection[] {
  const out: MenuSection[] = [];
  for (const g of layout) {
    const items: MenuItem[] = [];
    for (const id of g.ids) {
      const v = commandView(id, s);
      if (!v.shown) continue;
      // Delete on a part that is no item only hides it, which Hide already offers: its key does that.
      if (id === "item.delete" && !s.many && !s.part?.layer && (!s.list || s.list.index === null || s.list.piece)) continue;
      // Adding to the slide is the slide's own menu, not a thumbnail's.
      if (g.id === "insert" && where === "rail") continue;
      const c = command(id);
      const options = c.options?.(s);
      // A rail key does nothing on the slide: the slide's menu does not show it.
      const keys = c.rail && where !== "rail" ? [] : c.keys;
      const title = short(id, v.title);
      items.push({ id, title, ...(title !== v.title ? { hint: v.title } : {}), icon: c.icon, keys, disabled: v.disabled, pressed: v.pressed, ...(v.mixed ? { mixed: true } : {}), value: v.value, ...(options ? { options } : {}) });
    }
    if (items.length > 0) out.push({ id: g.id, items });
  }
  return out;
}

/**
 * The menu of a right click on the slide. With something selected (the part under
 * the pointer, which the right click selected first, or the text being typed): the
 * commands for it, as the toolbar has them, "Ask the assistant" last; the toolbar's
 * placeholders for what does not apply are left out. With nothing selected: the
 * slide's own commands, for the slide in `s.rail` (the one on the stage).
 */
export function slideMenu(s: EditState): MenuSection[] {
  return selectionLevel(s) !== "none" ? sections(s, SELECTION, "slide") : sections(s, SLIDE, "slide");
}

/** The menu of a slide in the rail (its ⋯ button and a right click on it), for the
 *  slide in `s.rail`. */
export function railMenu(s: EditState): MenuSection[] {
  return sections(s, SLIDE, "rail");
}

/** What a docked bar offers for the selection, in the toolbar's order: the selection's
 *  commands, as its context menu has them; nothing with nothing selected. */
export function barMenu(s: EditState): MenuSection[] {
  return selectionLevel(s) !== "none" ? sections(s, SELECTION, "slide") : [];
}

/** The ids of a menu in order. */
export function menuIds(m: MenuSection[]): CommandId[] {
  return m.flatMap((g) => g.items.map((i) => i.id));
}
