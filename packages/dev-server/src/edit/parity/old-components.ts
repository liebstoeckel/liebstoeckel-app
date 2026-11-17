// Registry components on a slide, read from the slide's own file: which elements
// are registry items (a tag the file imports from a deck module that is an item's
// target, under the item's export), what each prop states (a literal, the
// schema's default, or code), and the splices that change one of them: a prop, a
// cell of the data table, a row added, removed or moved, the chart type. The
// file is the only input; nothing a deck's page says decides what is written.
// Each splice carries the text it replaces. Pure and browser-safe.

import { attrOf, flatten, scanCode, scanElementAt, type JsxAttr, type JsxElement } from "../jsx-scan";
import { literalText, numberText, quoteOf, quoteString, readLiteral, readLiteralAt, replaceLit, valueOf, type Lit } from "../literal-value";
import { mdxBlocks } from "../blocks";
import { orderedSplices, splicesFit, type Splice } from "../splice";
import type { FileChange } from "./old-entry";
import type { Refusal } from "../plan";

/** A prop's schema, as a registry item's `meta.propsSchema` states it (the subset
 *  of JSON Schema the registry uses; structurally the registry's own type). */
export interface PropSchema {
  type?: "string" | "number" | "boolean" | "array" | "object" | Array<"string" | "number" | "boolean">;
  enum?: string[];
  format?: "color";
  items?: PropSchema;
  properties?: Record<string, PropSchema>;
  required?: string[];
  additionalProperties?: PropSchema | false;
  default?: unknown;
  $ref?: string;
  title?: string;
}

export interface PropsSchema extends PropSchema {
  type: "object";
  properties: Record<string, PropSchema>;
  $defs?: Record<string, PropSchema>;
}

/** A registry item as an editor reads it (an entry of the registry's `catalog.json`). */
export interface CatalogEntry {
  name: string;
  type: string;
  targets: string[];
  exports?: string;
  propsSchema?: PropsSchema;
  dataProp?: string;
}

/** Why something is not changed by hand, in the words the inspector shows. */
export const COMPONENT_WORDS = {
  stale: "The slide changed since this was shown. Try again in a moment.",
  code: "Calculated in code. Ask the assistant to change it.",
  elsewhere: "Comes from another file. Ask the assistant to change it.",
  shared: "Used in more than one place on this slide. Ask the assistant to change it.",
  color: "Colours come from the deck's brand. Ask the assistant to change one.",
  nested: "This data is nested, so it is not shown as a table. Ask the assistant to change it.",
  invalid: "This change cannot be made by hand. Ask the assistant.",
  lastRow: "A chart needs at least one row.",
  rowShape: "The last row is written in code, so a new one cannot be copied from it. Ask the assistant.",
  switchProps: "This chart has settings the other type does not take. Ask the assistant to change its type.",
  switchImport: "This chart is imported in a way that cannot be changed by hand. Ask the assistant.",
  value: "That value does not fit here.",
} as const;

const refuse = (code: Refusal["code"], words: string) => ({ ok: false as const, refusal: { code, words } });

/** Longest string a field takes by hand. */
export const MAX_FIELD = 2000;
/** Rows a table takes by hand. */
export const MAX_ROWS = 200;

// ---- where the components are ----

export interface ImportBinding {
  local: string;
  imported: string;
  spec: string;
  /** The whole statement, its line end included. */
  from: number;
  to: number;
  /** The names it binds, for removing one. */
  names: number;
}

/** Named imports of a file (`import { A, B as C } from "x"`), one per binding. */
export function namedImports(src: string): ImportBinding[] {
  const out: ImportBinding[] = [];
  const re = /^[ \t]*import\s+(?!type\b)(?:([A-Za-z_$][\w$]*)\s*,\s*)?\{([^}"';]*)\}\s*from\s*(["'])([^"'\n]+)\3[ \t]*;?[ \t]*(?:\r?\n|$)/gm;
  for (const m of src.matchAll(re)) {
    const parts = m[2]!.split(",").map((p) => p.trim()).filter(Boolean);
    for (const p of parts) {
      const pm = /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(p);
      if (!pm || p.startsWith("type ")) continue;
      out.push({ local: pm[2] ?? pm[1]!, imported: pm[1]!, spec: m[4]!, from: m.index!, to: m.index! + m[0].length, names: parts.length + (m[1] ? 1 : 0) });
    }
  }
  return out;
}

/** A relative specifier from `file` as a deck-relative path (no extension added). */
export function resolveSpec(file: string, spec: string): string | null {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const parts = file.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join("/");
}

const stripExt = (p: string) => p.replace(/\.(tsx|ts|jsx|js|mjs)$/, "");

/** The relative specifier from `file` to a deck path, without its extension. */
export function specFor(file: string, target: string): string {
  const from = file.split("/").slice(0, -1);
  const to = stripExt(target).split("/");
  let k = 0;
  while (k < from.length && k < to.length - 1 && from[k] === to[k]) k++;
  const up = from.length - k;
  const rest = to.slice(k).join("/");
  return up === 0 ? `./${rest}` : `${"../".repeat(up)}${rest}`;
}

/** The catalog entry an import names: its module is an item's first target and its
 *  export the item's. */
function itemFor(file: string, b: ImportBinding, catalog: readonly CatalogEntry[]): CatalogEntry | null {
  const path = resolveSpec(file, b.spec);
  if (path === null) return null;
  for (const c of catalog) {
    const target = c.targets[0];
    if (!target || !c.propsSchema) continue;
    const exported = (c.exports ?? "").split(",").map((s) => s.trim());
    if ((stripExt(target) === stripExt(path) || target === path) && exported.includes(b.imported)) return c;
  }
  return null;
}

/** The JSX elements of a slide file: all of a TSX file's; an MDX file's JSX blocks. */
export function elementsOf(file: string, src: string): JsxElement[] | null {
  if (file.endsWith(".mdx")) {
    const out: JsxElement[] = [];
    for (const b of mdxBlocks(src)) {
      if (b.kind !== "jsx") continue;
      const el = scanElementAt(src, b.from);
      if (el) out.push(el);
    }
    return flatten(out);
  }
  if (!/\.(tsx|jsx)$/.test(file)) return null;
  const top = scanCode(src);
  return top ? flatten(top) : null;
}

/** A registry component on the slide, by where its element starts. */
export interface ComponentRef {
  file: string;
  /** The element's start in the file, and its tag as written. */
  from: number;
  tag: string;
}

export interface FoundComponent extends ComponentRef {
  item: CatalogEntry;
  element: JsxElement;
  binding: ImportBinding;
}

/** The registry components a slide file uses, in source order. */
export function findComponents(file: string, src: string, catalog: readonly CatalogEntry[]): FoundComponent[] {
  const imports = namedImports(src);
  const byLocal = new Map<string, { item: CatalogEntry; binding: ImportBinding }>();
  for (const b of imports) {
    const item = itemFor(file, b, catalog);
    if (item) byLocal.set(b.local, { item, binding: b });
  }
  if (byLocal.size === 0) return [];
  const els = elementsOf(file, src) ?? [];
  const out: FoundComponent[] = [];
  for (const el of els) {
    const hit = byLocal.get(el.name);
    if (hit) out.push({ file, from: el.from, tag: el.name, item: hit.item, element: el, binding: hit.binding });
  }
  return out;
}

// ---- what each prop states ----

export type PropState =
  /** Written as a literal (in the attribute, or a const of the file used only there). */
  | "literal"
  /** Not written: the component's default applies. */
  | "default"
  | "code"
  | "elsewhere"
  | "shared"
  | "color";

export type FieldKind = "string" | "number" | "boolean" | "enum" | "table" | "list" | "nested";

export interface PropView {
  name: string;
  schema: PropSchema;
  required: boolean;
  field: FieldKind;
  state: PropState;
  /** The value shown: the literal's, or the default. */
  value: unknown;
  /** Words for a prop that is not changed by hand. */
  why: string | null;
  /** For a table: its columns (schema properties, then keys the rows add). */
  columns?: Array<{ key: string; type: "string" | "number" | "boolean"; color: boolean }>;
  /** The name of the const the value comes from, when it does. */
  via?: string;
}

export interface Inspected {
  ref: ComponentRef;
  item: CatalogEntry;
  title: string;
  props: PropView[];
  /** Where the element is, for "show in Code". */
  line: number;
}

function deref(schema: PropSchema, root: PropsSchema): PropSchema {
  let s = schema;
  for (let n = 0; s.$ref && n < 10; n++) {
    const m = /^#\/\$defs\/(.+)$/.exec(s.$ref);
    const d = m ? root.$defs?.[m[1]!] : undefined;
    if (!d) return {};
    const { $ref: _ref, ...rest } = s;
    s = { ...d, ...rest };
  }
  return s;
}

type Prim = "string" | "number" | "boolean";
const primOf = (s: PropSchema): Prim | null => (s.type === "string" || s.type === "number" || s.type === "boolean" ? s.type : null);

function fieldOf(s: PropSchema, root: PropsSchema): { field: FieldKind; columns?: PropView["columns"] } {
  if (s.type === "string" && s.enum) return { field: "enum" };
  const p = primOf(s);
  if (p) return { field: p };
  if (s.type === "array" && s.items) {
    const it = deref(s.items, root);
    const ip = primOf(it);
    if (ip) return { field: "list", columns: [{ key: "", type: ip, color: it.format === "color" }] };
    if (it.type === "object" && it.properties) {
      const columns: NonNullable<PropView["columns"]> = [];
      for (const [k, v] of Object.entries(it.properties)) {
        const vp = primOf(deref(v, root));
        if (!vp) return { field: "nested" };
        columns.push({ key: k, type: vp, color: v.format === "color" });
      }
      const extra = it.additionalProperties;
      if (extra && typeof extra === "object") {
        const types = Array.isArray(extra.type) ? extra.type : extra.type ? [extra.type] : [];
        if (!types.every((t) => t === "string" || t === "number" || t === "boolean")) return { field: "nested" };
      }
      return { field: "table", columns };
    }
  }
  return { field: "nested" };
}

/** A top-level `const NAME = <literal>` of the file, or of an MDX file's ESM. */
function constLiteral(src: string, name: string): { lit: Lit; declFrom: number } | null {
  const re = new RegExp(`^(?:export\\s+)?const\\s+${name.replace(/\$/g, "\\$")}\\s*(?::[^=\\n]+)?=\\s*`, "gm");
  const m = re.exec(src);
  if (!m) return null;
  const v = readLiteralAt(src, m.index + m[0].length);
  if (!v) return null;
  // The statement ends right after it.
  const tail = /^[ \t]*(?:;|\r?\n|$|\/\/|\/\*)/.exec(src.slice(v.to, v.to + 4));
  return tail ? { lit: v.lit, declFrom: m.index } : null;
}

/** How often `name` is used as a value in `src`: as a whole word, not inside a
 *  module specifier, and not where it is a name being given a value (a JSX
 *  attribute's name, the declaration itself). */
function wordCount(src: string, name: string): number {
  const re = new RegExp(`(?<![\\w$./'"@-])${name.replace(/\$/g, "\\$")}(?![\\w$/'"-])(?!\\s*(?::[^=\\n]+)?=(?![=>]))`, "g");
  return [...src.matchAll(re)].length;
}

/** What an attribute states: a literal (with where it is), or why not. */
function attrValue(src: string, a: JsxAttr | undefined): { state: "literal"; lit: Lit | null; jsxString?: { quote: string }; via?: string; value: unknown } | { state: "default" } | { state: "code" | "elsewhere" | "shared" } {
  if (!a) return { state: "default" };
  if (!a.value) return { state: "literal", lit: null, value: true };
  const v = src.slice(a.value.from, a.value.to);
  if (v.startsWith('"') || v.startsWith("'")) {
    const raw = v.slice(1, -1);
    // An entity in a JSX string renders as its character: not plain text by hand.
    if (/&[#\w]+;/.test(raw)) return { state: "code" };
    return { state: "literal", lit: { kind: "string", from: a.value.from + 1, to: a.value.to - 1, value: raw, quote: v[0] as '"' }, jsxString: { quote: v[0]! }, value: raw };
  }
  if (!v.startsWith("{")) return { state: "code" };
  const inner = readLiteral(src, a.value.from + 1, a.value.to - 1);
  if (inner) return { state: "literal", lit: inner, value: valueOf(inner) };
  const id = /^\{\s*([A-Za-z_$][\w$]*)\s*\}$/.exec(v);
  if (id) {
    const name = id[1]!;
    const c = constLiteral(src, name);
    if (!c) return { state: namedImports(src).some((b) => b.local === name) || new RegExp(`import[^;]*\\b${name}\\b`).test(src) ? "elsewhere" : "code" };
    // This one use, nothing else.
    if (wordCount(src, name) !== 1) return { state: "shared" };
    return { state: "literal", lit: c.lit, via: name, value: valueOf(c.lit) };
  }
  return { state: "code" };
}

const lineOf = (src: string, at: number) => src.slice(0, at).split("\n").length;

/** The inspector's view of one registry component. */
export function inspectComponent(c: FoundComponent, src: string): Inspected {
  const root = c.item.propsSchema!;
  const required = new Set(root.required ?? []);
  const props: PropView[] = [];
  for (const [name, raw] of Object.entries(root.properties)) {
    const schema = deref(raw, root);
    const { field, columns } = fieldOf(schema, root);
    const a = attrValue(src, attrOf(c.element, name));
    const base = { name, schema, required: required.has(name), field };
    if (schema.format === "color" || (field === "list" && columns?.[0]?.color)) {
      props.push({ ...base, state: "color", value: a.state === "literal" ? a.value : schema.default, why: COMPONENT_WORDS.color });
      continue;
    }
    if (a.state === "literal") {
      const cols = field === "table" ? tableColumns(columns!, a.value, schema, root) : columns;
      const nested = field === "nested";
      props.push({ ...base, state: "literal", value: a.value, why: nested ? COMPONENT_WORDS.nested : null, ...(cols ? { columns: cols } : {}), ...(a.via ? { via: a.via } : {}) });
    } else if (a.state === "default") {
      const cols = field === "table" ? tableColumns(columns!, schema.default, schema, root) : columns;
      props.push({ ...base, state: "default", value: schema.default, why: field === "nested" ? COMPONENT_WORDS.nested : null, ...(cols ? { columns: cols } : {}) });
    } else {
      props.push({ ...base, state: a.state, value: undefined, why: COMPONENT_WORDS[a.state] });
    }
  }
  return { ref: { file: c.file, from: c.from, tag: c.tag }, item: c.item, title: root.title ?? c.item.name, props, line: lineOf(src, c.from) };
}

/** Table columns: the schema's, then series keys the rows add (when it takes them). */
function tableColumns(columns: NonNullable<PropView["columns"]>, value: unknown, schema: PropSchema, root: PropsSchema): NonNullable<PropView["columns"]> {
  const it = schema.items ? deref(schema.items, root) : {};
  const extra = it.additionalProperties;
  if (!extra || typeof extra !== "object" || !Array.isArray(value)) return columns;
  const out = [...columns];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
      if (out.some((c) => c.key === k)) continue;
      const t = typeof v;
      if (t === "number" || t === "string" || t === "boolean") out.push({ key: k, type: t, color: false });
    }
  }
  return out;
}

// ---- changes ----

export type ComponentEdit =
  | { kind: "set"; prop: string; value: string | number | boolean }
  | { kind: "cell"; prop: string; row: number; key: string; value: string | number | boolean }
  | { kind: "add-row"; prop: string }
  | { kind: "delete-row"; prop: string; row: number }
  | { kind: "move-row"; prop: string; row: number; to: number }
  | { kind: "switch"; to: CatalogEntry };

export type ComponentPlanned = { ok: true; changes: FileChange[] } | { ok: false; refusal: Refusal };

export interface ComponentContext {
  read(file: string): string | null;
  catalog: readonly CatalogEntry[];
  /** The slide's own file: only it is changed. */
  slideFile: string | null;
}

/** A typed value checked against a field's type, as the value to write. */
export function checkValue(type: Prim | "enum", value: unknown, schema?: PropSchema): string | number | boolean | null {
  if (type === "number") return typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e15 ? value : null;
  if (type === "boolean") return typeof value === "boolean" ? value : null;
  if (typeof value !== "string" || value.length > MAX_FIELD) return null;
  if (type === "enum") return schema?.enum?.includes(value) ? value : null;
  return value;
}

/** A number as a person types it: "2,1" and "2.1" alike, spaces and a thousands
 *  separator in "1 200" or "1,200.5" allowed. Null when it is not a number. */
export function parseNumber(typed: string): number | null {
  let t = typed.trim().replace(/[\s\u00a0\u202f']/g, "");
  if (!t) return null;
  if (/^-?\d+,\d+$/.test(t)) t = t.replace(",", ".");
  else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
  else if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  if (!/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Find the component a ref names in the file as it is now. */
function locate(ctx: ComponentContext, ref: ComponentRef): { src: string; c: FoundComponent } | null {
  if (!ctx.slideFile || ref.file !== ctx.slideFile) return null;
  const src = ctx.read(ref.file);
  if (src === null) return null;
  const c = findComponents(ref.file, src, ctx.catalog).find((x) => x.from === ref.from && x.tag === ref.tag);
  return c ? { src, c } : null;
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

function valueSplice(src: string, view: { lit: Lit | null; jsxString?: { quote: string } }, a: JsxAttr, value: string | number | boolean): Splice | null {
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

/** The separator between two items of an array, in the array's own style. */
function itemGap(src: string, lit: Extract<Lit, { kind: "array" }>): string {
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

/** Plan one change to a registry component's props. */
export function planComponentEdit(ctx: ComponentContext, ref: ComponentRef, edit: ComponentEdit): ComponentPlanned {
  const at = locate(ctx, ref);
  if (!at) return refuse("stale", COMPONENT_WORDS.stale);
  const { src, c } = at;
  const root = c.item.propsSchema!;
  const splices: Splice[] = [];

  if (edit.kind === "switch") return planSwitch(ctx, src, c, edit.to);

  const raw = root.properties[edit.prop];
  if (!raw) return refuse("invalid", COMPONENT_WORDS.invalid);
  const schema = deref(raw, root);
  const { field, columns } = fieldOf(schema, root);
  if (schema.format === "color") return refuse("from-code", COMPONENT_WORDS.color);
  const attr = attrOf(c.element, edit.prop);
  const view = attrValue(src, attr);

  if (edit.kind === "set") {
    if (field !== "string" && field !== "number" && field !== "boolean" && field !== "enum") return refuse("invalid", COMPONENT_WORDS.invalid);
    const value = checkValue(field, edit.value, schema);
    if (value === null) return refuse("invalid", COMPONENT_WORDS.value);
    if (view.state === "default") {
      splices.push(addAttrSplice(src, c.element, `${edit.prop}=${attrText(value, quoteOf(null))}`));
    } else if (view.state === "literal") {
      const s = valueSplice(src, view, attr!, value);
      if (!s) return refuse("invalid", COMPONENT_WORDS.value);
      splices.push(s);
    } else return refuse("from-code", COMPONENT_WORDS[view.state]);
    return finish(ctx, ref.file, src, splices);
  }

  // Table edits.
  if (field !== "table" && field !== "list") return refuse("invalid", field === "nested" ? COMPONENT_WORDS.nested : COMPONENT_WORDS.invalid);
  if (columns?.some((col) => col.color) && field === "list") return refuse("from-code", COMPONENT_WORDS.color);
  let t = tableLit(src, c, edit.prop);
  if ("problem" in t && t.problem === "default") {
    // A table still at its default: write the default out first, then change it.
    const text = literalText(schema.default);
    if (text === null || !Array.isArray(schema.default)) return refuse("invalid", COMPONENT_WORDS.invalid);
    const seeded = addAttrSplice(src, c.element, `${edit.prop}={${text}}`);
    const next = src.slice(0, seeded.from) + seeded.insert + src.slice(seeded.to);
    const again = planComponentEdit({ ...ctx, read: (f) => (f === ref.file ? next : ctx.read(f)) }, ref, edit);
    if (!again.ok) return again;
    // Both steps as one change on the original text.
    const change = again.changes[0];
    if (!change || !("splices" in change)) return refuse("invalid", COMPONENT_WORDS.invalid);
    const after = applyAll(next, change.splices);
    return finish(ctx, ref.file, src, [{ from: seeded.from, to: seeded.from, expect: "", insert: after.slice(seeded.from, after.length - (src.length - seeded.from)) }]);
  }
  if ("problem" in t) return refuse("from-code", t.problem);
  const lit = t.lit;
  const items = lit.items;

  if (edit.kind === "cell") {
    const row = items[edit.row];
    if (!row) return refuse("stale", COMPONENT_WORDS.stale);
    if (field === "list") {
      const col = columns![0]!;
      const value = checkValue(col.type, edit.value);
      if (value === null || edit.key !== "") return refuse("invalid", COMPONENT_WORDS.value);
      const text = typeof value === "string" ? quoteString(value, quoteOf(row)) : String(typeof value === "number" ? numberText(value) : value);
      splices.push(replaceLit(src, row, text));
      return finish(ctx, ref.file, src, splices);
    }
    if (row.kind !== "object") return refuse("from-code", COMPONENT_WORDS.code);
    const col = columns!.find((x) => x.key === edit.key) ?? (() => {
      const it = schema.items ? deref(schema.items, root) : {};
      const extra = it.additionalProperties;
      if (!extra || typeof extra !== "object") return undefined;
      const existing = row.entries.find((e) => e.key === edit.key);
      const type = existing ? existing.value.kind : typeof edit.value;
      return type === "number" || type === "string" || type === "boolean" ? { key: edit.key, type: type as Prim, color: false } : undefined;
    })();
    if (!col) return refuse("invalid", COMPONENT_WORDS.invalid);
    if (col.color) return refuse("from-code", COMPONENT_WORDS.color);
    const value = checkValue(col.type, edit.value);
    if (value === null) return refuse("invalid", COMPONENT_WORDS.value);
    const entry = row.entries.find((e) => e.key === edit.key);
    const q = quoteOf(lit);
    const text = typeof value === "string" ? quoteString(value, q) : typeof value === "number" ? numberText(value)! : String(value);
    if (entry) {
      if (entry.value.kind === "array" || entry.value.kind === "object") return refuse("invalid", COMPONENT_WORDS.nested);
      splices.push(replaceLit(src, entry.value, text));
    } else {
      // The row does not state this key yet: add it after its last entry.
      const key = /^[A-Za-z_$][\w$]*$/.test(edit.key) ? edit.key : quoteString(edit.key, q);
      const lastEntry = row.entries[row.entries.length - 1];
      if (lastEntry) splices.push({ from: lastEntry.value.to, to: lastEntry.value.to, expect: "", insert: `, ${key}: ${text}` });
      else splices.push({ from: row.from, to: row.to, expect: src.slice(row.from, row.to), insert: `{ ${key}: ${text} }` });
    }
    return finish(ctx, ref.file, src, splices);
  }

  if (edit.kind === "add-row") {
    if (items.length >= MAX_ROWS) return refuse("too-much", COMPONENT_WORDS.invalid);
    const text = newRowText(src, lit, schema, root);
    if (text === null) return refuse("from-code", COMPONENT_WORDS.rowShape);
    const last = items[items.length - 1];
    if (!last) {
      splices.push({ from: lit.from + 1, to: lit.to - 1, expect: src.slice(lit.from + 1, lit.to - 1), insert: text });
    } else {
      const gap = itemGap(src, lit);
      const after = /^\s*,/.exec(src.slice(last.to, lit.to - 1));
      if (after) {
        // A trailing comma: the new row goes after it, and keeps one of its own.
        const at = last.to + after[0].length;
        splices.push({ from: at, to: at, expect: "", insert: gap.replace(/^\s*,/, "") + text + "," });
      } else splices.push({ from: last.to, to: last.to, expect: "", insert: gap + text });
    }
    return finish(ctx, ref.file, src, splices);
  }

  if (edit.kind === "delete-row") {
    const row = items[edit.row];
    if (!row) return refuse("stale", COMPONENT_WORDS.stale);
    if (items.length <= 1) return refuse("invalid", COMPONENT_WORDS.lastRow);
    const next = items[edit.row + 1];
    const prev = items[edit.row - 1];
    if (next) {
      splices.push({ from: row.from, to: next.from, expect: src.slice(row.from, next.from), insert: "" });
    } else {
      splices.push({ from: prev!.to, to: row.to, expect: src.slice(prev!.to, row.to), insert: "" });
    }
    return finish(ctx, ref.file, src, splices);
  }

  // move-row: the two rows' texts change places.
  const a = items[edit.row];
  const b = items[edit.to];
  if (!a || !b) return refuse("stale", COMPONENT_WORDS.stale);
  if (edit.row === edit.to) return { ok: true, changes: [] };
  const lo = Math.min(edit.row, edit.to);
  const hi = Math.max(edit.row, edit.to);
  const texts = items.map((it) => src.slice(it.from, it.to));
  const order = texts.slice();
  const [moved] = order.splice(edit.row, 1);
  order.splice(edit.to, 0, moved!);
  for (let k = lo; k <= hi; k++) if (order[k] !== texts[k]) splices.push({ from: items[k]!.from, to: items[k]!.to, expect: texts[k]!, insert: order[k]! });
  return finish(ctx, ref.file, src, splices);
}

function applyAll(src: string, splices: readonly Splice[]): string {
  let out = src;
  for (const s of [...splices].sort((x, y) => y.from - x.from)) out = out.slice(0, s.from) + s.insert + out.slice(s.to);
  return out;
}

function finish(_ctx: ComponentContext, file: string, src: string, splices: Splice[]): ComponentPlanned {
  if (splices.length === 0) return { ok: true, changes: [] };
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(src, sorted)) return refuse("invalid", COMPONENT_WORDS.invalid);
  return { ok: true, changes: [{ file, splices: sorted }] };
}

// ---- the chart type ----

/** The rows a data prop holds, as a comparable shape. */
function rowShape(item: CatalogEntry): string | null {
  const root = item.propsSchema;
  const dp = item.dataProp;
  if (!root || !dp || !root.properties[dp]) return null;
  return JSON.stringify(deref(root.properties[dp]!, root).items ?? null, (k, v) => (k === "default" || k === "title" ? undefined : v));
}

/** Registry charts another one can become: the same rows, from `among`. */
export function sameShape(item: CatalogEntry, among: readonly CatalogEntry[]): CatalogEntry[] {
  const shape = rowShape(item);
  if (!shape || shape === "null") return [];
  return among.filter((o) => o.type === item.type && rowShape(o) === shape);
}

function planSwitch(ctx: ComponentContext, src: string, c: FoundComponent, to: CatalogEntry): ComponentPlanned {
  if (to.name === c.item.name) return { ok: true, changes: [] };
  if (!sameShape(c.item, ctx.catalog).some((o) => o.name === to.name)) return refuse("invalid", COMPONENT_WORDS.invalid);
  const props = to.propsSchema!.properties;
  for (const a of c.element.attrs) {
    if (a.name === null) return refuse("invalid", COMPONENT_WORDS.switchProps);
    if (a.name === "key" || a.name.startsWith("data-")) continue;
    if (!props[a.name]) return refuse("invalid", COMPONENT_WORDS.switchProps);
  }
  const exported = (to.exports ?? "").split(",")[0]!.trim();
  const target = to.targets[0];
  if (!exported || !target) return refuse("invalid", COMPONENT_WORDS.invalid);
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
  return finish(ctx, c.file, src, splices);
}

/** Files a change to `to` needs that the deck does not have: the item and the
 *  registry items it depends on are resolved by the caller from the server. */
export function missingTargets(to: CatalogEntry, exists: (file: string) => boolean): string[] {
  return to.targets.filter((t) => !exists(t));
}
