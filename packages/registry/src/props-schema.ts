/**
 * Derive a component's props schema from its TypeScript source, so the schema an
 * editor builds a form from is the component's own types and defaults, not a
 * second description that can drift. Syntactic only (no type checker): the props
 * type must be written in the file itself (a type literal, or interfaces and type
 * aliases declared next to it), and every default the parameter destructuring
 * states must be a literal or a top-level `const` holding one. Anything else
 * throws, so the generator fails instead of publishing a vague schema.
 *
 * Runs at generation and test time in the repository (it needs `typescript`); the
 * published items carry its output.
 */
import ts from "typescript";
import type { PropSchema, PropsSchema } from "./schema.ts";

export interface DerivedProps {
  schema: PropsSchema;
  /** The prop holding the component's data, when it has one. */
  dataProp?: string;
}

/** String props whose names say they hold a colour. */
const COLOR_NAME = /^(color|colour)$|(Color|Colour)$/;

class Unsupported extends Error {}

export function derivePropsSchema(source: string, fileName: string, exportName: string, opts: { title?: string; dataProp?: string } = {}): DerivedProps {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const decls = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  const consts = new Map<string, ts.Expression>();
  let fn: ts.FunctionDeclaration | null = null;
  for (const st of sf.statements) {
    if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) decls.set(st.name.text, st);
    else if (ts.isVariableStatement(st) && st.declarationList.flags & ts.NodeFlags.Const) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) consts.set(d.name.text, d.initializer);
    } else if (ts.isFunctionDeclaration(st) && st.name?.text === exportName && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) fn = st;
  }
  const where = (n: ts.Node) => {
    const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
    return `${fileName}:${line + 1}`;
  };
  if (!fn) throw new Unsupported(`${fileName}: no exported function ${exportName}`);
  const param = (fn as ts.FunctionDeclaration).parameters[0];
  if (!param || !param.type) throw new Unsupported(`${fileName}: ${exportName} has no typed props parameter`);

  const defs: Record<string, PropSchema> = {};
  const visiting = new Set<string>();

  const literalValue = (e: ts.Expression): unknown => {
    while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
    if (ts.isNumericLiteral(e)) return Number(e.text);
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)) return -Number(e.operand.text);
    if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (e.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (e.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isArrayLiteralExpression(e)) return e.elements.map((x) => literalValue(x));
    if (ts.isObjectLiteralExpression(e)) {
      const out: Record<string, unknown> = {};
      for (const p of e.properties) {
        if (!ts.isPropertyAssignment(p)) throw new Unsupported(`${where(p)}: only plain properties in a default`);
        const key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name) ? p.name.text : null;
        if (key === null) throw new Unsupported(`${where(p)}: computed key in a default`);
        out[key] = literalValue(p.initializer);
      }
      return out;
    }
    if (ts.isIdentifier(e) && consts.has(e.text)) return literalValue(consts.get(e.text)!);
    throw new Unsupported(`${where(e)}: a default that is not a literal`);
  };

  const typeSchema = (t: ts.TypeNode, name: string): PropSchema => {
    switch (t.kind) {
      case ts.SyntaxKind.StringKeyword:
        return COLOR_NAME.test(name) ? { type: "string", format: "color" } : { type: "string" };
      case ts.SyntaxKind.NumberKeyword:
        return { type: "number" };
      case ts.SyntaxKind.BooleanKeyword:
        return { type: "boolean" };
    }
    if (ts.isParenthesizedTypeNode(t)) return typeSchema(t.type, name);
    if (ts.isArrayTypeNode(t)) return { type: "array", items: typeSchema(t.elementType, name) };
    if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && t.typeName.text === "Array" && t.typeArguments?.length === 1) return { type: "array", items: typeSchema(t.typeArguments[0]!, name) };
    if (ts.isTypeOperatorNode(t) && t.operator === ts.SyntaxKind.ReadonlyKeyword) return typeSchema(t.type, name);
    if (ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)) return { type: "string", enum: [t.literal.text] };
    if (ts.isUnionTypeNode(t)) {
      const parts = t.types.filter((x) => x.kind !== ts.SyntaxKind.UndefinedKeyword);
      if (parts.every((x) => ts.isLiteralTypeNode(x) && ts.isStringLiteral(x.literal))) return { type: "string", enum: parts.map((x) => ((x as ts.LiteralTypeNode).literal as ts.StringLiteral).text) };
      const prim = parts.map((x) => (x.kind === ts.SyntaxKind.StringKeyword ? "string" : x.kind === ts.SyntaxKind.NumberKeyword ? "number" : x.kind === ts.SyntaxKind.BooleanKeyword ? "boolean" : null));
      if (prim.every((p): p is "string" | "number" | "boolean" => p !== null)) return parts.length === 1 ? { type: prim[0]! } : { type: [...new Set(prim)].sort() };
      throw new Unsupported(`${where(t)}: a union the schema cannot express`);
    }
    if (ts.isTypeLiteralNode(t)) return objectSchema(t.members);
    if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && !t.typeArguments) {
      const ref = t.typeName.text;
      const decl = decls.get(ref);
      if (!decl) throw new Unsupported(`${where(t)}: ${ref} is not declared in this file`);
      if (visiting.has(ref)) return { $ref: `#/$defs/${ref}` };
      visiting.add(ref);
      const s = ts.isInterfaceDeclaration(decl) ? objectSchema(decl.members) : typeSchema(decl.type, name);
      visiting.delete(ref);
      // A recursive declaration is named once in $defs and referred to.
      if (JSON.stringify(s).includes(`"#/$defs/${ref}"`)) {
        defs[ref] = s;
        return { $ref: `#/$defs/${ref}` };
      }
      return s;
    }
    throw new Unsupported(`${where(t)}: a type the schema cannot express`);
  };

  const objectSchema = (members: ts.NodeArray<ts.TypeElement>): PropSchema => {
    const properties: Record<string, PropSchema> = {};
    const required: string[] = [];
    let additional: PropSchema | undefined;
    for (const m of members) {
      if (ts.isPropertySignature(m) && m.type && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) {
        const key = m.name.text;
        properties[key] = typeSchema(m.type, key);
        if (!m.questionToken) required.push(key);
      } else if (ts.isIndexSignatureDeclaration(m) && m.type) {
        // Template literal index signatures (`data-${string}`) are for pass-through
        // attributes, not settings.
        const p = m.parameters[0];
        if (p?.type && p.type.kind === ts.SyntaxKind.StringKeyword) additional = typeSchema(m.type, "");
      } else if (!ts.isIndexSignatureDeclaration(m)) throw new Unsupported(`${where(m)}: a member the schema cannot express`);
    }
    return { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: additional ?? false };
  };

  const props = typeSchema(param.type, "");
  if (props.type !== "object" || !props.properties) throw new Unsupported(`${fileName}: ${exportName}'s props are not an object type`);

  // Defaults from the destructuring pattern.
  const properties = props.properties;
  if (ts.isObjectBindingPattern(param.name)) {
    for (const el of param.name.elements) {
      const key = el.propertyName && (ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : null;
      if (!key || el.dotDotDotToken) continue;
      if (el.initializer && properties[key]) properties[key] = { ...properties[key], default: literalValue(el.initializer) };
    }
  }

  const dataProp = opts.dataProp ?? ("data" in properties ? "data" : undefined);
  if (dataProp && !properties[dataProp]) throw new Unsupported(`${fileName}: no prop ${dataProp}`);
  const schema: PropsSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...(opts.title ? { title: opts.title } : {}),
    ...props,
    ...(Object.keys(defs).length ? { $defs: defs } : {}),
  } as PropsSchema;
  return dataProp ? { schema, dataProp } : { schema };
}
