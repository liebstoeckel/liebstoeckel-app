// The document model of a slide: a reading of its source, rebuilt from the text on
// every change and never stored. For a layout slide (one element imported from the
// layouts' package, its props written as literals) it is a list of nodes, each with
// its path (the part name the layouts document: `title`, `bullets.2`,
// `bullets.2.detail`, `left.bullets.0`, `stat.1.label`; a prop's own name where it
// renders as no part of its own), its kind from the layout schema, where it is
// written, and its value, or why it cannot be changed by hand. The `parts` overrides
// are read onto the nodes they name. The file stays the only truth: an editor plans
// every change against a fresh reading. Pure and browser-safe.

import { LAYOUT_SCHEMA, layoutLists, type LayoutField, type LayoutList, type PartOverride } from "@liebstoeckel/components/markup";
import type { JsxElement } from "../jsx-scan";
import { readLiteral, valueOf, type Lit } from "../literal-value";
import { PART_NAME } from "../parts";
import { jsxAttrString, layoutElement } from "../rich";

/** Why a node cannot be changed by hand, in words for the person. */
export const MODEL_WORDS = {
  code: "This is worked out in code in the slide's file. Ask the assistant to change it.",
  spread: "The slide hands its settings over with a spread (...), so they cannot be changed by hand. Ask the assistant.",
  twice: "This is written twice in the slide's file, and only the last one shows. Ask the assistant to tidy it up.",
  partsCode: "The hand changes of this slide are worked out in code, so they cannot be changed by hand. Ask the assistant.",
} as const;

export type NodeKind = LayoutField["kind"] | "item" | "container";

export interface DocNode {
  path: string;
  kind: NodeKind;
  /** Where the value is written (a JSX string attribute with its quotes, or a
   *  literal); null when it is not written (an optional prop left out). */
  range: { from: number; to: number } | null;
  /** The value as plain data, when it is plain data. */
  value?: unknown;
  /** Why it cannot be changed by hand, in words. */
  why?: string;
  /** The path is a part name: it takes overrides. */
  part: boolean;
  /** The overrides the `parts` prop states for it. */
  override?: PartOverride;
  /** A list: its entry in the layout schema and how many items it has. */
  list?: LayoutList & { count: number };
  /** An item of a list: the list's path and its place in it. */
  item?: { list: string; index: number };
  /** An item whose text is a string or a `text` field: that string. */
  text?: { range: { from: number; to: number }; value: string };
}

export interface SlideDoc {
  kind: "layout";
  file: string;
  layout: string;
  element: JsxElement;
  /** The nodes in the order the layout's schema lists them. */
  nodes: DocNode[];
  /** The `parts` prop: its overrides by key, or why they cannot be read. */
  parts: { attr: boolean; overrides: Record<string, PartOverride> } | { attr: true; why: string };
  /** What the reading stumbled over, with the reason in words. */
  problems: Array<{ path: string; why: string }>;
}

type Range = { from: number; to: number };

/** Read a slide file. Null when it is not a layout slide (another reader's). */
export function readSlide(file: string, text: string): SlideDoc | null {
  const found = layoutElement(file, text);
  if (!found || !Object.hasOwn(LAYOUT_SCHEMA, found.layout)) return null;
  const { el, layout } = found;
  const schema = LAYOUT_SCHEMA[layout]!;
  const lists = layoutLists(layout);
  const nodes: DocNode[] = [];
  const problems: SlideDoc["problems"] = [];
  const spread = el.attrs.some((a) => a.name === null);
  if (spread) problems.push({ path: "", why: MODEL_WORDS.spread });

  const add = (n: DocNode) => {
    nodes.push(n);
    if (n.why && n.why !== MODEL_WORDS.spread) problems.push({ path: n.path, why: n.why });
  };

  /** A field's node and its children, from its literal (null: code), as the schema says. */
  const walk = (f: LayoutField, path: string, part: boolean, range: Range | null, lit: Lit | null | "absent", why?: string) => {
    // The overrides are read on their own below; the free layer is not edited by hand here.
    if (f.kind === "parts" || f.kind === "layer") return;
    if (why) return add({ path, kind: f.kind, range, why, part: part && f.kind !== "list" });
    if (lit === "absent") {
      // Not written: a list or an object can still be filled in by hand.
      add({ path, kind: f.kind, range: null, part: part && f.kind !== "list", ...(f.kind === "list" ? { list: { ...listOf(path), count: 0 } } : {}) });
      return;
    }
    if (lit === null) {
      // A slot holds JSX: it is the deck's content, never a value to write.
      if (f.kind === "slot") return add({ path, kind: f.kind, range, part });
      return add({ path, kind: f.kind, range, why: MODEL_WORDS.code, part: part && f.kind !== "list" });
    }
    // The literal itself, not the braces around an attribute's value.
    range = { from: lit.from, to: lit.to };
    if (f.kind === "object") {
      if (lit.kind !== "object") return add({ path, kind: f.kind, range, why: MODEL_WORDS.code, part });
      const twice = duplicateKey(lit);
      if (twice) return add({ path, kind: f.kind, range, why: MODEL_WORDS.twice, part });
      add({ path, kind: f.kind, range, value: valueOf(lit), part });
      for (const [key, g] of Object.entries(f.fields)) {
        const e = lit.entries.find((x) => x.key === key);
        const childPart = !!g.part;
        walk(g, `${path}.${g.part ?? key}`, part && childPart, e ? { from: e.value.from, to: e.value.to } : null, e ? e.value : "absent");
      }
      return;
    }
    if (f.kind === "list") {
      const l = listOf(path);
      if (lit.kind !== "array") return add({ path, kind: "list", range, why: MODEL_WORDS.code, part: false });
      add({ path, kind: "list", range, value: valueOf(lit), part: false, list: { ...l, count: lit.items.length } });
      lit.items.forEach((item, i) => readItem(f, l, `${path}.${i}`, i, item));
      return;
    }
    add({ path, kind: f.kind, range, value: valueOf(lit), part });
  };

  const listOf = (path: string): LayoutList => lists.find((l) => l.part === path)!;

  const readItem = (f: Extract<LayoutField, { kind: "list" }>, l: LayoutList, path: string, index: number, item: Lit) => {
    const at = { from: item.from, to: item.to };
    const base = { path, kind: "item" as const, range: at, part: true, item: { list: l.part, index } };
    if (item.kind === "string") {
      if (f.shorthand || f.item.kind === "text") return add({ ...base, value: item.value, text: { range: at, value: item.value } });
      return add({ ...base, why: MODEL_WORDS.code });
    }
    if (item.kind !== "object" || f.item.kind !== "object") return add({ ...base, why: MODEL_WORDS.code });
    if (duplicateKey(item)) return add({ ...base, why: MODEL_WORDS.twice });
    const textEntry = f.shorthand ? item.entries.find((e) => e.key === f.shorthand) : undefined;
    add({ ...base, value: valueOf(item), ...(textEntry && textEntry.value.kind === "string" ? { text: { range: { from: textEntry.value.from, to: textEntry.value.to }, value: textEntry.value.value } } : {}) });
    for (const [key, g] of Object.entries(f.item.fields)) {
      if (key === f.shorthand) continue;
      const e = item.entries.find((x) => x.key === key);
      walk(g, `${path}.${g.part ?? key}`, !!g.part, e ? { from: e.value.from, to: e.value.to } : null, e ? e.value : "absent");
    }
  };

  for (const [key, f] of Object.entries(schema.props)) {
    if (f.kind === "parts" || f.kind === "layer") continue;
    const path = f.kind === "list" ? f.part : (f.part ?? key);
    const part = f.kind !== "list" && !!f.part;
    const named = el.attrs.filter((a) => a.name === key);
    if (key === "children") {
      // Children are the element's content, not an attribute.
      const range = el.selfClosing ? null : { from: el.childrenFrom, to: el.childrenTo };
      walk(f, path, part, range, range && text.slice(range.from, range.to).trim() ? null : "absent");
      continue;
    }
    if (named.length > 1) {
      walk(f, path, part, { from: named[0]!.from, to: named[named.length - 1]!.to }, null, MODEL_WORDS.twice);
      continue;
    }
    const a = named[0];
    if (spread) {
      walk(f, path, part, a?.value ?? null, null, MODEL_WORDS.spread);
      continue;
    }
    if (!a) {
      walk(f, path, part, null, "absent");
      continue;
    }
    if (!a.value) {
      walk(f, path, part, { from: a.from, to: a.to }, null);
      continue;
    }
    const raw = text.slice(a.value.from, a.value.to);
    if (raw[0] === '"' || raw[0] === "'") {
      const v = jsxAttrString(raw.slice(1, -1));
      if (v === null || (f.kind !== "text" && f.kind !== "number-or-text" && f.kind !== "enum")) walk(f, path, part, a.value, null);
      else add({ path, kind: f.kind, range: a.value, value: v, part });
      continue;
    }
    const lit = raw[0] === "{" ? readLiteral(text, a.value.from + 1, a.value.to - 1, { duplicates: true }) : null;
    walk(f, path, part, a.value, lit);
  }

  // The parts around a list's items that are no prop of their own (`list`, `stats`).
  for (const l of lists) {
    if (l.container && !nodes.some((n) => n.path === l.container)) {
      const at = nodes.findIndex((n) => n.path === l.part);
      nodes.splice(at < 0 ? nodes.length : at, 0, { path: l.container, kind: "container", range: null, part: true });
    }
  }

  // The overrides, onto the nodes they name.
  const partsAttrs = el.attrs.filter((a) => a.name === "parts");
  let parts: SlideDoc["parts"];
  if (partsAttrs.length === 0) parts = { attr: false, overrides: {} };
  else {
    const read = spread || partsAttrs.length > 1 ? null : readOverrides(text, partsAttrs[0]!);
    parts = read ? { attr: true, overrides: read } : { attr: true, why: spread ? MODEL_WORDS.spread : partsAttrs.length > 1 ? MODEL_WORDS.twice : MODEL_WORDS.partsCode };
    if (!read) problems.push({ path: "parts", why: (parts as { why: string }).why });
  }
  if ("overrides" in parts) for (const n of nodes) if (n.part && Object.hasOwn(parts.overrides, n.path)) n.override = parts.overrides[n.path];

  return { kind: "layout", file, layout, element: el, nodes, parts, problems };
}

function duplicateKey(lit: Extract<Lit, { kind: "object" }>): string | null {
  const seen = new Set<string>();
  for (const e of lit.entries) {
    if (seen.has(e.key)) return e.key;
    seen.add(e.key);
  }
  return null;
}

/** The `parts` literal as overrides by part name; null when it is not plain data. */
function readOverrides(src: string, a: JsxElement["attrs"][number]): Record<string, PartOverride> | null {
  if (!a.value || src[a.value.from] !== "{") return null;
  const lit = readLiteral(src, a.value.from + 1, a.value.to - 1);
  if (!lit || lit.kind !== "object") return null;
  const out: Record<string, PartOverride> = {};
  for (const e of lit.entries) {
    if (e.value.kind !== "object" || !PART_NAME.test(e.key) || Object.hasOwn(out, e.key)) return null;
    out[e.key] = valueOf(e.value) as PartOverride;
  }
  return out;
}

/** The node at a path. */
export function nodeAt(doc: SlideDoc, path: string): DocNode | undefined {
  return doc.nodes.find((n) => n.path === path);
}
