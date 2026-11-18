#!/usr/bin/env bun
/**
 * Generate `layout-schema.ts` from the layouts' own TypeScript, so the description an
 * editor reads (props and their kinds, the part each renders as, the lists with their
 * bounds and a new item, the role of each prop) is the layouts' types, not a second
 * copy that can drift. TypeScript gives the kinds; what it cannot say comes from tags
 * in each prop's doc comment:
 *
 *   @part <name>        the part the prop renders as (relative to what holds it)
 *   @container <name>   for a list: the part around all of its items
 *   @min <n> @max <n>   for a list: how many items it may have when edited by hand
 *   @newItem <json>     for a list: what a new item starts as
 *   @role <role>        title, kicker, lede, items, picture or figure
 *   @placeholder <json> what a new slide made from the layout writes for the prop
 *
 * and in the layout function's own doc comment:
 *
 *   @name <words>       its name in a gallery of layouts ("Two columns")
 *   @summary <words>    one line on what it is for
 *
 * Syntactic only (no type checker): a prop's type must be a keyword, a string literal
 * union, an array, a union of string and one object type, an interface of a layout
 * file, `SlideImage` (with a placement), `ReactNode`, `Parts<...>` or `LayerItem[]`. Anything else
 * throws, so the generator fails instead of writing a vague schema.
 *
 * Runs in the repository (it needs `typescript`):
 *   bun run packages/components/src/layout-schema-gen.ts
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import type { LayoutField, LayoutRole, LayoutSchema, LayoutValue } from "./markup";

const LAYOUTS_DIR = join(import.meta.dir, "layouts");
const OUT = join(import.meta.dir, "layout-schema.ts");
const ROLES: readonly LayoutRole[] = ["title", "kicker", "lede", "items", "picture", "figure"];

class Unsupported extends Error {}

type Decl = { node: ts.InterfaceDeclaration | ts.TypeAliasDeclaration; sf: ts.SourceFile };

/** The tags of a member's doc comment, as text. */
function tagsOf(m: ts.Node): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of ts.getJSDocTags(m)) {
    const c = typeof t.comment === "string" ? t.comment : (t.comment ?? []).map((x) => x.text).join("");
    out[t.tagName.text] = c.trim();
  }
  return out;
}

export function deriveLayoutSchema(dir = LAYOUTS_DIR): Record<string, LayoutSchema> {
  const files = readdirSync(dir)
    .filter((f) => /^[A-Z]\w*Slide\.tsx$/.test(f))
    .sort();
  const decls = new Map<string, Decl>();
  const sources: Array<{ sf: ts.SourceFile; name: string }> = [];
  for (const f of files) {
    const sf = ts.createSourceFile(f, readFileSync(join(dir, f), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    for (const st of sf.statements) if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) decls.set(st.name.text, { node: st, sf });
    sources.push({ sf, name: f.replace(/\.tsx$/, "") });
  }

  const where = (n: ts.Node) => {
    const sf = n.getSourceFile();
    return `${sf.fileName}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  };
  const refName = (t: ts.TypeNode) => (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) ? t.typeName.text : null);
  const stringLits = (types: readonly ts.TypeNode[]) =>
    types.every((x) => ts.isLiteralTypeNode(x) && ts.isStringLiteral(x.literal)) ? types.map((x) => ((x as ts.LiteralTypeNode).literal as ts.StringLiteral).text) : null;

  const fieldsOf = (members: ts.NodeArray<ts.TypeElement>): Record<string, LayoutField> => {
    const out: Record<string, LayoutField> = {};
    for (const m of members) {
      if (!ts.isPropertySignature(m) || !m.type || !(ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) throw new Unsupported(`${where(m)}: a member the schema cannot express`);
      out[m.name.text] = fieldOf(m, m.type, !m.questionToken);
    }
    return out;
  };

  const valueOf = (t: ts.TypeNode): LayoutValue => {
    switch (t.kind) {
      case ts.SyntaxKind.StringKeyword:
        return { kind: "text" };
      case ts.SyntaxKind.NumberKeyword:
        return { kind: "number" };
      case ts.SyntaxKind.BooleanKeyword:
        return { kind: "boolean" };
    }
    if (ts.isParenthesizedTypeNode(t)) return valueOf(t.type);
    if (ts.isUnionTypeNode(t)) {
      const parts = t.types.filter((x) => x.kind !== ts.SyntaxKind.UndefinedKeyword);
      const lits = stringLits(parts);
      if (lits) return { kind: "enum", values: lits };
      const kinds = new Set(parts.map((x) => x.kind));
      if (parts.length === 2 && kinds.has(ts.SyntaxKind.StringKeyword) && kinds.has(ts.SyntaxKind.NumberKeyword)) return { kind: "number-or-text" };
      throw new Unsupported(`${where(t)}: a union the schema cannot express`);
    }
    if (ts.isTypeLiteralNode(t)) return { kind: "object", fields: fieldsOf(t.members) };
    if (ts.isIntersectionTypeNode(t) && t.types.some((x) => refName(x) === "SlideImage")) {
      // A picture with more fields: only a placement is known.
      let placements: string[] | undefined;
      for (const x of t.types) {
        if (refName(x) === "SlideImage") continue;
        if (!ts.isTypeLiteralNode(x)) throw new Unsupported(`${where(x)}: a picture with fields the schema cannot express`);
        for (const m of x.members) {
          const v = ts.isPropertySignature(m) && m.type && ts.isIdentifier(m.name) && m.name.text === "placement" ? valueOf(m.type) : null;
          if (!v || v.kind !== "enum") throw new Unsupported(`${where(m)}: a picture field the schema cannot express`);
          placements = [...v.values];
        }
      }
      return { kind: "picture", ...(placements ? { placements } : {}) };
    }
    const ref = refName(t);
    if (ref === "SlideImage") return { kind: "picture" };
    if (ref === "ReactNode") return { kind: "slot" };
    if (ref === "Parts") return { kind: "parts" };
    if (ref && !(t as ts.TypeReferenceNode).typeArguments) {
      const d = decls.get(ref);
      if (!d) throw new Unsupported(`${where(t)}: ${ref} is not declared in a layout file`);
      return ts.isInterfaceDeclaration(d.node) ? { kind: "object", fields: fieldsOf(d.node.members) } : valueOf(d.node.type);
    }
    throw new Unsupported(`${where(t)}: a type the schema cannot express`);
  };

  /** A list's item: a string or an object is the item (a string standing for the
   *  object's `text`, as a bullet does). */
  const itemOf = (t: ts.TypeNode): { item: LayoutValue; shorthand?: string } => {
    while (ts.isParenthesizedTypeNode(t)) t = t.type;
    if (ts.isUnionTypeNode(t)) {
      const str = t.types.find((x) => x.kind === ts.SyntaxKind.StringKeyword);
      const rest = t.types.filter((x) => x !== str);
      if (str && rest.length === 1) {
        const item = valueOf(rest[0]!);
        if (item.kind !== "object" || item.fields.text?.kind !== "text") throw new Unsupported(`${where(t)}: a string can only stand for an object with a text field`);
        return { item, shorthand: "text" };
      }
    }
    return { item: valueOf(t) };
  };

  function fieldOf(m: ts.PropertySignature, t: ts.TypeNode, required: boolean): LayoutField {
    const tags = tagsOf(m);
    const role = tags.role;
    if (role !== undefined && !(ROLES as readonly string[]).includes(role)) throw new Unsupported(`${where(m)}: unknown role ${role}`);
    const part = tags.part;
    if (part !== undefined && !/^[a-z]{1,20}$/.test(part)) throw new Unsupported(`${where(m)}: a part is one lower-case word`);
    let placeholder: unknown;
    if (tags.placeholder !== undefined) {
      try {
        placeholder = JSON.parse(tags.placeholder);
      } catch {
        throw new Unsupported(`${where(m)}: @placeholder is not JSON`);
      }
    }
    const extra = { required, ...(part ? { part } : {}), ...(role ? { role: role as LayoutRole } : {}), ...(placeholder !== undefined ? { placeholder } : {}) };
    let inner = t;
    while (ts.isParenthesizedTypeNode(inner)) inner = inner.type;
    const isArray = ts.isArrayTypeNode(inner);
    // The free layer: a list of items placed by numbers, read by its own closed rules.
    if (isArray && refName((inner as ts.ArrayTypeNode).elementType) === "LayerItem") {
      if (Object.keys(tags).length) throw new Unsupported(`${where(m)}: the layer takes no tags`);
      return { kind: "layer", required };
    }
    if (!isArray) {
      if ("min" in tags || "max" in tags || "newItem" in tags || "container" in tags) throw new Unsupported(`${where(m)}: list tags on a prop that is not a list`);
      return { ...valueOf(inner), ...extra } as LayoutField;
    }
    if (!part) throw new Unsupported(`${where(m)}: a list needs @part (the name of its items)`);
    const min = Number(tags.min);
    const max = Number(tags.max);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < Math.max(1, min)) throw new Unsupported(`${where(m)}: a list needs @min and @max`);
    if (tags.newItem === undefined) throw new Unsupported(`${where(m)}: a list needs @newItem`);
    let newItem: unknown;
    try {
      newItem = JSON.parse(tags.newItem);
    } catch {
      throw new Unsupported(`${where(m)}: @newItem is not JSON`);
    }
    const { item, shorthand } = itemOf((inner as ts.ArrayTypeNode).elementType);
    const container = tags.container;
    if (container !== undefined && !/^[a-z]{1,20}$/.test(container)) throw new Unsupported(`${where(m)}: a container is one lower-case word`);
    return { kind: "list", item, part, ...(container ? { container } : {}), min, max, newItem, ...(shorthand ? { shorthand } : {}), required, ...(role ? { role: role as LayoutRole } : {}), ...(placeholder !== undefined ? { placeholder } : {}) } as LayoutField;
  }

  const out: Record<string, LayoutSchema> = {};
  for (const { sf, name } of sources) {
    const fn = sf.statements.find((st): st is ts.FunctionDeclaration => ts.isFunctionDeclaration(st) && st.name?.text === name && !!st.modifiers?.some((x) => x.kind === ts.SyntaxKind.ExportKeyword));
    if (!fn) throw new Unsupported(`${sf.fileName}: no exported function ${name}`);
    const param = fn.parameters[0];
    if (!param?.type || !ts.isTypeLiteralNode(param.type)) throw new Unsupported(`${sf.fileName}: ${name}'s props are not written as a type literal`);
    const tags = tagsOf(fn);
    if (!tags.name || !tags.summary) throw new Unsupported(`${sf.fileName}: ${name}'s doc comment needs @name and @summary (the gallery shows them)`);
    out[name] = { name: tags.name, summary: tags.summary, props: fieldsOf(param.type.members) };
  }
  return out;
}

/** The text of `layout-schema.ts`. */
export function layoutSchemaText(schema = deriveLayoutSchema()): string {
  return `// Generated from the layouts' own types and the tags in their doc comments by
// layout-schema-gen.ts. Do not edit; run: bun run packages/components/src/layout-schema-gen.ts

import type { LayoutSchema } from "./markup";

/** Each layout of this package as an editor reads it: its props with their kinds, the
 *  part each renders as, its lists with their bounds and what a new item starts as,
 *  and the role of each prop. */
export const LAYOUT_SCHEMA: Readonly<Record<string, LayoutSchema>> = ${JSON.stringify(schema, null, 2)};
`;
}

if (import.meta.main) {
  writeFileSync(OUT, layoutSchemaText());
  console.log(`wrote ${OUT}`);
}
