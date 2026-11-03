import { describe, expect, test } from "bun:test";
import { derivePropsSchema } from "./props-schema.ts";

const src = (body: string) => `import { useMemo } from "react";\n${body}`;

describe("derivePropsSchema", () => {
  test("types, optional props, enums and defaults from the destructuring", () => {
    const { schema, dataProp } = derivePropsSchema(
      src(`export interface Row { label: string; value: number; note?: string }
const DEFAULT: Row[] = [{ label: "A", value: 1 }];
export function Chart({ data = DEFAULT, mode = "row", on = true, size = -2 }: { data?: Row[]; mode?: "row" | "column"; on?: boolean; size?: number; title: string }) { return null; }`),
      "Chart.tsx",
      "Chart",
      { title: "Chart" },
    );
    expect(dataProp).toBe("data");
    expect(schema.title).toBe("Chart");
    expect(schema.required).toEqual(["title"]);
    expect(schema.properties.data).toEqual({
      type: "array",
      items: { type: "object", properties: { label: { type: "string" }, value: { type: "number" }, note: { type: "string" } }, required: ["label", "value"], additionalProperties: false },
      default: [{ label: "A", value: 1 }],
    });
    expect(schema.properties.mode).toEqual({ type: "string", enum: ["row", "column"], default: "row" });
    expect(schema.properties.on).toEqual({ type: "boolean", default: true });
    expect(schema.properties.size).toEqual({ type: "number", default: -2 });
  });

  test("colour strings are marked, index signatures become extra columns, recursion goes through $defs", () => {
    const { schema } = derivePropsSchema(
      src(`export interface Node { name: string; children?: Node[] }
export interface S { label: string; [series: string]: number | string }
export function T({ tree, rows, color }: { tree?: Node; rows?: S[]; color?: string; [data: \`data-\${string}\`]: string | undefined }) { return null; }`),
      "T.tsx",
      "T",
    );
    expect(schema.properties.color).toEqual({ type: "string", format: "color" });
    expect(schema.properties.rows!.items!.additionalProperties).toEqual({ type: ["number", "string"] });
    expect(schema.properties.tree).toEqual({ $ref: "#/$defs/Node" });
    expect(schema.$defs!.Node!.properties!.children).toEqual({ type: "array", items: { $ref: "#/$defs/Node" } });
    // A pass-through `data-*` signature is not a setting.
    expect(schema.additionalProperties).toBe(false);
  });

  test("what the schema cannot say fails instead of guessing", () => {
    expect(() => derivePropsSchema(src(`import type { ReactNode } from "react";\nexport function A({ x }: { x: ReactNode }) { return null; }`), "A.tsx", "A")).toThrow(/not declared in this file/);
    expect(() => derivePropsSchema(src(`export function A({ x = Math.PI }: { x?: number }) { return null; }`), "A.tsx", "A")).toThrow(/not a literal/);
    expect(() => derivePropsSchema(src(`export function A(props: { x: Date | string }) { return null; }`), "A.tsx", "A")).toThrow(/union/);
    expect(() => derivePropsSchema(src(`export function B() { return null; }`), "A.tsx", "A")).toThrow(/no exported function A/);
  });
});
