import { test, expect, describe } from "bun:test";
import { join } from "node:path";
import { REGISTRY_ROOT } from "./index.ts";
import { validateItem, type RegistryIndex, type RegistryItem } from "./schema.ts";

// The generated registry data is the agent-facing API. These tests are the
// regression guard against `meta` drifting away from the source it documents.

const index = (await Bun.file(join(REGISTRY_ROOT, "registry.json")).json()) as RegistryIndex;
const items = await Promise.all(
  index.items.map((i) => Bun.file(join(REGISTRY_ROOT, "items", `${i.name}.json`)).json() as Promise<RegistryItem>),
);

describe("registry item agent-metadata", () => {
  test("registry.json is non-empty and every entry has an item file", () => {
    expect(index.items.length).toBeGreaterThan(0);
    expect(items.length).toBe(index.items.length);
  });

  test("every item validates against the contract", () => {
    for (const it of items) expect(() => validateItem(it)).not.toThrow();
  });

  test("every item carries meta.exports and a copy-paste example", () => {
    for (const it of items) {
      expect(it.meta, `${it.name} missing meta`).toBeDefined();
      expect(it.meta!.exports, `${it.name} missing meta.exports`).toBeTruthy();
      expect(it.meta!.example, `${it.name} missing meta.example`).toBeTruthy();
    }
  });

  test("every chart advertises a dataShape so an agent can wire data without reading source", () => {
    for (const it of items.filter((i) => i.type === "registry:chart")) {
      expect(it.meta!.dataShape, `${it.name} (chart) missing meta.dataShape`).toBeTruthy();
    }
  });

  test("meta.exports names a real exported symbol in the item's source file", async () => {
    for (const it of items) {
      const src = await Bun.file(join(REGISTRY_ROOT, it.files[0]!.path)).text();
      // first export listed (e.g. "BarChart", or "BrandAxisBottom, BrandAxisLeft")
      const first = it.meta!.exports!.split(",")[0]!.trim();
      expect(src, `${it.name}: source does not export ${first}`).toContain(`export function ${first}`);
    }
  });
});

describe("props schemas (generated from each component's own types)", () => {
  test("the committed manifests and catalog are what the generator derives from the sources (no drift)", async () => {
    const { deriveItems, itemText, catalogText } = await import("./gen.ts");
    const derived = await deriveItems();
    // A Windows checkout may turn the committed files' line ends into CRLF; the generator writes LF.
    const lf = (text: string) => text.replace(/\r\n/g, "\n");
    for (const item of derived) {
      const committed = lf(await Bun.file(join(REGISTRY_ROOT, "items", `${item.name}.json`)).text());
      expect(committed, `${item.name}: run \`bun run packages/registry/src/gen.ts\``).toBe(itemText(item));
    }
    expect(lf(await Bun.file(join(REGISTRY_ROOT, "src", "catalog.json")).text())).toBe(catalogText(derived));
  });

  test("every chart has a props schema and names its data prop", () => {
    for (const it of items.filter((i) => i.type === "registry:chart")) {
      expect(it.meta!.propsSchema, `${it.name} missing propsSchema`).toBeDefined();
      expect(it.meta!.dataProp, `${it.name} missing dataProp`).toBeTruthy();
      expect(it.meta!.propsSchema!.properties[it.meta!.dataProp!]!.default, `${it.name}: its data has a default to insert`).toBeDefined();
    }
  });

  test("the terse props string names every prop the schema has", () => {
    for (const it of items.filter((i) => i.meta?.propsSchema)) {
      for (const key of Object.keys(it.meta!.propsSchema!.properties)) {
        expect(it.meta!.props, `${it.name}: meta.props does not mention ${key}`).toMatch(new RegExp(`\\b${key}\\??:`));
      }
    }
  });
});
