// Registry components on a slide, read from the slide's own file: which elements
// are registry items (a tag the file imports from a deck module that is an item's
// target, under the item's export), and what each prop states (a literal, the
// schema's default, or code). The changes to them are ops of the document model
// (model/component.ts). The file is the only input; nothing a deck's page says
// decides what is written. Pure and browser-safe.

import { attrOf, flatten, scanCode, scanElementAt, type JsxAttr, type JsxElement } from "./jsx-scan";
import { readLiteral, readLiteralAt, valueOf, type Lit } from "./literal-value";
import { mdxBlocks } from "./blocks";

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

export const stripExt = (p: string) => p.replace(/\.(tsx|ts|jsx|js|mjs)$/, "");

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
  /** A chart placed freely on the slide's layer: its item's id (`from` is where the
   *  item's literal starts). */
  layer?: string;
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

export function deref(schema: PropSchema, root: PropsSchema): PropSchema {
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

export type Prim = "string" | "number" | "boolean";
export const primOf = (s: PropSchema): Prim | null => (s.type === "string" || s.type === "number" || s.type === "boolean" ? s.type : null);

export function fieldOf(s: PropSchema, root: PropsSchema): { field: FieldKind; columns?: PropView["columns"] } {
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
export function wordCount(src: string, name: string): number {
  const re = new RegExp(`(?<![\\w$./'"@-])${name.replace(/\$/g, "\\$")}(?![\\w$/'"-])(?!\\s*(?::[^=\\n]+)?=(?![=>]))`, "g");
  return [...src.matchAll(re)].length;
}

/** What an attribute states: a literal (with where it is), or why not. */
export function attrValue(src: string, a: JsxAttr | undefined): { state: "literal"; lit: Lit | null; jsxString?: { quote: string }; via?: string; value: unknown } | { state: "default" } | { state: "code" | "elsewhere" | "shared" } {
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

/** Files a change to `to` needs that the deck does not have: the item and the
 *  registry items it depends on are resolved by the caller from the server. */
export function missingTargets(to: CatalogEntry, exists: (file: string) => boolean): string[] {
  return to.targets.filter((t) => !exists(t));
}
