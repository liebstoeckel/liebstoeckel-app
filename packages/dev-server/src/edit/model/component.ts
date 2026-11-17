// Registry components on a slide as nodes of its document model, and the changes to
// their props as ops. A component is `component.N`, the Nth registry component of
// the slide's own file in source order (on a layout, an MDX or a code slide alike);
// below it a prop (`component.0.width`), a row of its data table or a value of a
// plain list (`component.0.data.2`), and a cell of a row (`component.0.data.2.value`).
//
// - `set` on a prop: a literal, a top-level const of the file used only there, or
//   a prop not written yet (then it is written out);
// - `set` on a cell; a table still at its default is written out first;
// - `insert`, `remove`, `move` on the rows of a table or a list;
// - `set` on the component itself, with another registry item's name: the chart
//   type changes (the tag renamed, the import swapped), only to an item of the
//   catalog with the same rows.
//
// Values are checked against the item's `propsSchema`; colours, nested props and
// anything written as code refuse with the reason in words. Only the slide's own
// file is changed. Pure and browser-safe.

import { attrOf, type JsxElement } from "../jsx-scan";
import { literalText, numberText, quoteOf, quoteString, replaceLit, type Lit } from "../literal-value";
import type { Splice } from "../splice";
import { COMPONENT_WORDS, MAX_ROWS, attrValue, checkValue, deref, fieldOf, findComponents, namedImports, primOf, resolveSpec, sameShape, specFor, stripExt, wordCount, type CatalogEntry, type ComponentEdit, type ComponentRef, type FoundComponent, type Inspected, type Prim, type PropSchema, type PropsSchema } from "../components";
import { finish, refuse, type OpPlanned } from "./result";

/** A component's path: `component.N`, then a prop, a row and a cell's key. */
const PATH = /^component\.(0|[1-9]\d?)(?:\.([A-Za-z_$][\w$]{0,60})(?:\.(0|[1-9]\d{0,3})(?:\.([^\n]{1,100}))?)?)?$/;

export const COMPONENT_PATH = /^component\./;

/** What a component path names. */
export interface ComponentAt {
  index: number;
  prop: string | null;
  row: number | null;
  key: string | null;
}

export function componentAt(path: unknown): ComponentAt | null {
  const m = typeof path === "string" ? PATH.exec(path) : null;
  if (!m) return null;
  return { index: Number(m[1]), prop: m[2] ?? null, row: m[3] === undefined ? null : Number(m[3]), key: m[4] ?? null };
}

/** The path of a component the inspector names by where it starts, in the file as
 *  it is now; null when no registry component starts there with that tag any more
 *  (the slide changed: nothing is changed by its old place). */
export function componentPath(file: string, src: string, catalog: readonly CatalogEntry[], ref: ComponentRef): string | null {
  if (ref.file !== file) return null;
  const i = findComponents(file, src, catalog).findIndex((c) => c.from === ref.from && c.tag === ref.tag);
  return i < 0 ? null : `component.${i}`;
}

/** A change to a registry component, named by path. */
export type ComponentOp =
  | { op: "set"; path: string; value: unknown }
  | { op: "insert"; list: string; index: number }
  | { op: "remove"; path: string }
  | { op: "move"; path: string; to: { list: string; index: number } };

/** An edit of the inspector (Properties) as its op on the component at `path`. A new
 *  row goes at the end of the rows the inspector shows. */
export function componentEditOp(path: string, view: Pick<Inspected, "props">, edit: ComponentEdit): ComponentOp {
  switch (edit.kind) {
    case "set":
      return { op: "set", path: `${path}.${edit.prop}`, value: edit.value };
    case "cell":
      return { op: "set", path: `${path}.${edit.prop}.${edit.row}${edit.key === "" ? "" : `.${edit.key}`}`, value: edit.value };
    case "add-row": {
      const v = view.props.find((p) => p.name === edit.prop)?.value;
      return { op: "insert", list: `${path}.${edit.prop}`, index: Array.isArray(v) ? v.length : 0 };
    }
    case "delete-row":
      return { op: "remove", path: `${path}.${edit.prop}.${edit.row}` };
    case "move-row":
      return { op: "move", path: `${path}.${edit.prop}.${edit.row}`, to: { list: `${path}.${edit.prop}`, index: edit.to } };
    case "switch":
      return { op: "set", path, value: edit.to.name };
  }
}

const indentAt = (src: string, at: number) => /^[ \t]*/.exec(src.slice(src.lastIndexOf("\n", at - 1) + 1))![0];

/** Text for a value written where a JSX attribute's value goes. */
function attrText(value: string | number | boolean, quote: '"' | "'"): string {
  if (typeof value === "string") {
    // A plain JSX string when it can be one: no quote of its kind, no entity, one line.
    if (!value.includes(quote) && !/[&\n\r\u2028\u2029{}]/.test(value)) return `${quote}${value}${quote}`;
    return `{${quoteString(value, quote)}}`;
  }
  return `{${typeof value === "number" ? numberText(value) : String(value)}}`;
}

/** The splice that adds `name=value` at the end of the opening tag's attributes. */
function addAttrSplice(src: string, el: JsxElement, text: string): Splice {
  const last = el.attrs[el.attrs.length - 1];
  const at = last ? last.to : el.nameTo;
  const multiline = last ? src.slice(el.nameTo, last.to).includes("\n") : false;
  const sep = multiline ? `\n${indentAt(src, last!.from)}` : " ";
  return { from: at, to: at, expect: "", insert: sep + text };
}

function valueSplice(src: string, view: { lit: Lit | null; jsxString?: { quote: string } }, a: { from: number; to: number; name: string | null; value: { from: number; to: number } | null }, value: string | number | boolean): Splice | null {
  if (view.jsxString) {
    // Replace the whole attribute value: it may change from a string to an expression.
    return { from: a.value!.from, to: a.value!.to, expect: src.slice(a.value!.from, a.value!.to), insert: attrText(value, view.jsxString.quote as '"') };
  }
  if (!view.lit) {
    // A bare attribute (`on`): true as it is, anything else written out.
    return { from: a.from, to: a.to, expect: src.slice(a.from, a.to), insert: `${a.name}=${attrText(value, '"')}` };
  }
  const lit = view.lit;
  const text = typeof value === "string" ? quoteString(value, quoteOf(lit)) : typeof value === "number" ? numberText(value) : String(value);
  return text === null ? null : replaceLit(src, lit, text);
}

/** The literal array behind a table prop, and where to write new values. */
function tableLit(src: string, c: FoundComponent, prop: string): { lit: Extract<Lit, { kind: "array" }> } | { problem: string } {
  const a = attrValue(src, attrOf(c.element, prop));
  if (a.state === "default") return { problem: "default" };
  if (a.state !== "literal") return { problem: COMPONENT_WORDS[a.state] };
  if (!a.lit || a.lit.kind !== "array") return { problem: COMPONENT_WORDS.invalid };
  return { lit: a.lit };
}

/** The separator between two items of an array, in the array's own style (the gap
 *  before its last item). */
function rowGap(src: string, lit: Extract<Lit, { kind: "array" }>): string {
  const items = lit.items;
  if (items.length >= 2) {
    const g = src.slice(items[items.length - 2]!.to, items[items.length - 1]!.from);
    if (/^\s*,\s*$/.test(g)) return g;
  }
  const body = src.slice(lit.from, lit.to);
  if (body.includes("\n") && items.length > 0) return `,\n${indentAt(src, items[items.length - 1]!.from)}`;
  return ", ";
}

/** A new row's text: the last row's with each value replaced (keeps its style). */
function newRowText(src: string, lit: Extract<Lit, { kind: "array" }>, schema: PropSchema, root: PropsSchema): string | null {
  const items = lit.items;
  const it = schema.items ? deref(schema.items, root) : {};
  const blank = (t: string | undefined, key: string) => (t === "number" ? 0 : t === "boolean" ? false : key === "label" || key === "name" ? "New" : "");
  const last = items[items.length - 1];
  if (!last) {
    const p = primOf(it);
    if (p) return literalText(blank(p, ""));
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(it.properties ?? {})) row[k] = blank(primOf(deref(v, root)) ?? undefined, k);
    return literalText(row);
  }
  if (last.kind !== "object") {
    const p = primOf(it);
    return p ? literalText(blank(p, "")) : null;
  }
  let text = src.slice(last.from, last.to);
  // From the end, so earlier offsets stay right.
  for (const e of [...last.entries].reverse()) {
    const v = e.value;
    if (v.kind !== "string" && v.kind !== "number" && v.kind !== "boolean") return null;
    const fresh = v.kind === "number" ? "0" : v.kind === "boolean" ? "false" : quoteString(String(blank("string", e.key)), v.quote === "'" ? "'" : '"');
    text = text.slice(0, v.from - last.from) + fresh + text.slice(v.to - last.from);
  }
  return text;
}

function applyAll(src: string, splices: readonly Splice[]): string {
  let out = src;
  for (const s of [...splices].sort((x, y) => y.from - x.from)) out = out.slice(0, s.from) + s.insert + out.slice(s.to);
  return out;
}

/** What the op is about: the component, and for a prop, its name and the row. */
function target(op: ComponentOp): { at: ComponentAt; to?: ComponentAt } | null {
  if (!op || typeof op !== "object") return null;
  if (op.op === "insert") {
    const at = componentAt(op.list);
    return at && at.prop && at.row === null && Number.isInteger(op.index) && op.index >= 0 ? { at } : null;
  }
  const at = componentAt(op.path);
  if (!at) return null;
  if (op.op === "set") return { at };
  if (!at.prop || at.row === null || at.key !== null) return null;
  if (op.op === "remove") return { at };
  const to = op.to && typeof op.to === "object" ? componentAt(op.to.list) : null;
  if (!to || to.index !== at.index || to.prop !== at.prop || to.row !== null || !Number.isInteger(op.to.index) || op.to.index < 0) return null;
  return { at, to };
}

/** Plan one change to a registry component of a slide file. */
export function planComponentOp(file: string, src: string, op: ComponentOp, catalog: readonly CatalogEntry[]): OpPlanned {
  const t = target(op);
  if (!t) return refuse("invalid", COMPONENT_WORDS.invalid);
  const c = findComponents(file, src, catalog)[t.at.index];
  if (!c) return refuse("stale", COMPONENT_WORDS.stale);
  const base = `component.${t.at.index}`;
  const root = c.item.propsSchema!;
  const splices: Splice[] = [];

  // The component itself: its kind.
  if (!t.at.prop) {
    if (op.op !== "set" || typeof op.value !== "string") return refuse("invalid", COMPONENT_WORDS.invalid);
    const to = catalog.find((x) => x.name === op.value);
    if (!to) return refuse("invalid", COMPONENT_WORDS.invalid);
    return planSwitch(file, src, c, to, catalog, base);
  }

  const prop = t.at.prop;
  const raw = root.properties[prop];
  if (!raw) return refuse("invalid", COMPONENT_WORDS.invalid);
  const schema = deref(raw, root);
  const { field, columns } = fieldOf(schema, root);
  if (schema.format === "color") return refuse("code", COMPONENT_WORDS.color);
  const attr = attrOf(c.element, prop);
  const view = attrValue(src, attr);

  if (op.op === "set" && t.at.row === null) {
    if (field !== "string" && field !== "number" && field !== "boolean" && field !== "enum") return refuse("invalid", COMPONENT_WORDS.invalid);
    const value = checkValue(field, op.value, schema);
    if (value === null) return refuse("invalid", COMPONENT_WORDS.value);
    if (view.state === "default") {
      splices.push(addAttrSplice(src, c.element, `${prop}=${attrText(value, quoteOf(null))}`));
    } else if (view.state === "literal") {
      const s = valueSplice(src, view, attr!, value);
      if (!s) return refuse("invalid", COMPONENT_WORDS.value);
      splices.push(s);
    } else return refuse("code", COMPONENT_WORDS[view.state]);
    return finish(src, splices, { path: `${base}.${prop}` });
  }

  // Table and list edits.
  if (field !== "table" && field !== "list") return refuse("invalid", field === "nested" ? COMPONENT_WORDS.nested : COMPONENT_WORDS.invalid);
  if (columns?.some((col) => col.color) && field === "list") return refuse("code", COMPONENT_WORDS.color);
  const tl = tableLit(src, c, prop);
  if ("problem" in tl && tl.problem === "default") {
    // A table still at its default: write the default out first, then change it.
    const text = literalText(schema.default);
    if (text === null || !Array.isArray(schema.default)) return refuse("invalid", COMPONENT_WORDS.invalid);
    const seeded = addAttrSplice(src, c.element, `${prop}={${text}}`);
    const next = src.slice(0, seeded.from) + seeded.insert + src.slice(seeded.to);
    const again = planComponentOp(file, next, op, catalog);
    if (!again.ok) return again;
    // Both steps as one change on the original text.
    const after = applyAll(next, again.splices);
    return finish(src, [{ from: seeded.from, to: seeded.from, expect: "", insert: after.slice(seeded.from, after.length - (src.length - seeded.from)) }], again.selection);
  }
  if ("problem" in tl) return refuse("code", tl.problem);
  const lit = tl.lit;
  const items = lit.items;
  const list = `${base}.${prop}`;

  if (op.op === "set") {
    const r = t.at.row!;
    const key = t.at.key ?? "";
    const row = items[r];
    if (!row) return refuse("stale", COMPONENT_WORDS.stale);
    const path = `${list}.${r}${t.at.key !== null ? `.${key}` : ""}`;
    if (field === "list") {
      const col = columns![0]!;
      const value = checkValue(col.type, op.value);
      if (value === null || key !== "") return refuse("invalid", COMPONENT_WORDS.value);
      const text = typeof value === "string" ? quoteString(value, quoteOf(row)) : String(typeof value === "number" ? numberText(value) : value);
      splices.push(replaceLit(src, row, text));
      return finish(src, splices, { path });
    }
    if (row.kind !== "object") return refuse("code", COMPONENT_WORDS.code);
    const col =
      columns!.find((x) => x.key === key) ??
      (() => {
        const it = schema.items ? deref(schema.items, root) : {};
        const extra = it.additionalProperties;
        if (!extra || typeof extra !== "object") return undefined;
        const existing = row.entries.find((e) => e.key === key);
        const type = existing ? existing.value.kind : typeof op.value;
        return type === "number" || type === "string" || type === "boolean" ? { key, type: type as Prim, color: false } : undefined;
      })();
    if (!col) return refuse("invalid", COMPONENT_WORDS.invalid);
    if (col.color) return refuse("code", COMPONENT_WORDS.color);
    const value = checkValue(col.type, op.value);
    if (value === null) return refuse("invalid", COMPONENT_WORDS.value);
    const entry = row.entries.find((e) => e.key === key);
    const q = quoteOf(lit);
    const text = typeof value === "string" ? quoteString(value, q) : typeof value === "number" ? numberText(value)! : String(value);
    if (entry) {
      if (entry.value.kind === "array" || entry.value.kind === "object") return refuse("invalid", COMPONENT_WORDS.nested);
      splices.push(replaceLit(src, entry.value, text));
    } else {
      // The row does not state this key yet: add it after its last entry.
      const keyText = /^[A-Za-z_$][\w$]*$/.test(key) ? key : quoteString(key, q);
      const lastEntry = row.entries[row.entries.length - 1];
      if (lastEntry) splices.push({ from: lastEntry.value.to, to: lastEntry.value.to, expect: "", insert: `, ${keyText}: ${text}` });
      else splices.push({ from: row.from, to: row.to, expect: src.slice(row.from, row.to), insert: `{ ${keyText}: ${text} }` });
    }
    return finish(src, splices, { path });
  }

  if (op.op === "insert") {
    if (items.length >= MAX_ROWS) return refuse("bounds", COMPONENT_WORDS.invalid);
    if (op.index > items.length) return refuse("invalid", COMPONENT_WORDS.invalid);
    const text = newRowText(src, lit, schema, root);
    if (text === null) return refuse("code", COMPONENT_WORDS.rowShape);
    const last = items[items.length - 1];
    if (!last) {
      splices.push({ from: lit.from + 1, to: lit.to - 1, expect: src.slice(lit.from + 1, lit.to - 1), insert: text });
    } else if (op.index < items.length) {
      // Before a row: the new one and the separator that follows it.
      const at = items[op.index]!.from;
      const gap = op.index > 0 ? src.slice(items[op.index - 1]!.to, at) : rowGap(src, lit);
      splices.push({ from: at, to: at, expect: "", insert: text + (/^\s*,\s*$/.test(gap) ? gap : ", ") });
    } else {
      const gap = rowGap(src, lit);
      const after = /^\s*,/.exec(src.slice(last.to, lit.to - 1));
      if (after) {
        // A trailing comma: the new row goes after it, and keeps one of its own.
        const at = last.to + after[0].length;
        splices.push({ from: at, to: at, expect: "", insert: gap.replace(/^\s*,/, "") + text + "," });
      } else splices.push({ from: last.to, to: last.to, expect: "", insert: gap + text });
    }
    return finish(src, splices, { path: `${list}.${op.index}` });
  }

  if (op.op === "remove") {
    const r = t.at.row!;
    const row = items[r];
    if (!row) return refuse("stale", COMPONENT_WORDS.stale);
    if (items.length <= 1) return refuse("invalid", COMPONENT_WORDS.lastRow);
    const next = items[r + 1];
    const prev = items[r - 1];
    if (next) splices.push({ from: row.from, to: next.from, expect: src.slice(row.from, next.from), insert: "" });
    else splices.push({ from: prev!.to, to: row.to, expect: src.slice(prev!.to, row.to), insert: "" });
    return finish(src, splices, { path: `${list}.${Math.min(r, items.length - 2)}` });
  }

  // move: the rows' texts change places.
  const from = t.at.row!;
  const to = op.op === "move" ? op.to.index : -1;
  const a = items[from];
  const b = items[to];
  if (!a || !b) return refuse("stale", COMPONENT_WORDS.stale);
  if (from === to) return { ok: true, splices: [], selection: { path: `${list}.${to}` } };
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const texts = items.map((it) => src.slice(it.from, it.to));
  const order = texts.slice();
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved!);
  for (let k = lo; k <= hi; k++) if (order[k] !== texts[k]) splices.push({ from: items[k]!.from, to: items[k]!.to, expect: texts[k]!, insert: order[k]! });
  return finish(src, splices, { path: `${list}.${to}` });
}

function planSwitch(file: string, src: string, c: FoundComponent, to: CatalogEntry, catalog: readonly CatalogEntry[], base: string): OpPlanned {
  if (to.name === c.item.name) return { ok: true, splices: [], selection: { path: base } };
  if (!sameShape(c.item, catalog).some((o) => o.name === to.name)) return refuse("invalid", COMPONENT_WORDS.invalid);
  const props = to.propsSchema!.properties;
  for (const a of c.element.attrs) {
    if (a.name === null) return refuse("invalid", COMPONENT_WORDS.switchProps);
    if (a.name === "key" || a.name.startsWith("data-")) continue;
    if (!props[a.name]) return refuse("invalid", COMPONENT_WORDS.switchProps);
  }
  // The new tag and import are the catalog item's own export and file, nothing else.
  const exported = (to.exports ?? "").split(",")[0]!.trim();
  const target = to.targets[0];
  if (!exported || !/^[A-Z][\w$]*$/.test(exported) || !target) return refuse("invalid", COMPONENT_WORDS.invalid);
  const splices: Splice[] = [];
  const imports = namedImports(src);
  // The new name: imported already from the right module, or imported now.
  const existing = imports.find((b) => b.imported === exported && resolveSpec(c.file, b.spec) !== null && stripExt(resolveSpec(c.file, b.spec)!) === stripExt(target));
  let local = existing?.local;
  if (!local) {
    if (wordCount(src, exported) > 0) return refuse("invalid", COMPONENT_WORDS.switchImport);
    local = exported;
    const old = c.binding;
    const oldPath = resolveSpec(c.file, old.spec);
    const oldTarget = c.item.targets[0];
    if (!oldPath || !oldTarget || stripExt(oldPath) !== stripExt(oldTarget)) return refuse("invalid", COMPONENT_WORDS.switchImport);
    const spec = specFor(c.file, target);
    const q = /from\s*(["'])/.exec(src.slice(old.from, old.to))?.[1] ?? '"';
    const semi = /;[ \t]*\r?\n?$/.test(src.slice(old.from, old.to));
    const indent = indentAt(src, old.from);
    const endsLine = src[old.to - 1] === "\n";
    const line = `${indent}import { ${exported} } from ${q}${spec}${q}${semi ? ";" : ""}`;
    splices.push({ from: old.to, to: old.to, expect: "", insert: endsLine ? `${line}\n` : `\n${line}` });
  }
  const el = c.element;
  splices.push({ from: el.nameFrom, to: el.nameTo, expect: el.name, insert: local });
  if (!el.selfClosing) {
    const nf = src.indexOf(el.name, el.closeFrom + 2);
    if (nf < 0 || nf >= el.to) return refuse("invalid", COMPONENT_WORDS.invalid);
    splices.push({ from: nf, to: nf + el.name.length, expect: el.name, insert: local });
  }
  // The old import goes when nothing else uses its name.
  const old = c.binding;
  const uses = wordCount(src, old.local) - (el.selfClosing ? 1 : 2);
  if (old.names === 1 && uses === 1) splices.push({ from: old.from, to: old.to, expect: src.slice(old.from, old.to), insert: "" });
  void file;
  return finish(src, splices, { path: base });
}
