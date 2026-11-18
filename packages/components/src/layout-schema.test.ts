import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAYOUT_PARTS, LAYOUT_SCHEMA, layoutLists } from "./markup";
import { layoutSchemaText } from "./layout-schema-gen";

// The part names each layout documented before the schema existed: the schema has to
// say exactly these, so `parts` keys in existing decks keep their meaning.
const BEFORE: Record<string, { fixed: string[]; indexed: string[]; arrays: Record<string, string>; containers: string[] }> = {
  TitleSlide: { fixed: ["kicker", "title", "subtitle", "byline", "image"], indexed: [], arrays: {}, containers: ["image"] },
  SectionSlide: { fixed: ["index", "title", "subtitle"], indexed: [], arrays: {}, containers: ["index"] },
  BulletsSlide: { fixed: ["kicker", "title", "list"], indexed: ["bullets", "bullets.detail"], arrays: { bullets: "bullets" }, containers: ["list"] },
  TwoColumnSlide: {
    fixed: ["kicker", "title", "left", "right"],
    indexed: ["left.bullets", "left.bullets.detail", "right.bullets", "right.bullets.detail"],
    arrays: { "left.bullets": "left.bullets", "right.bullets": "right.bullets" },
    containers: ["left", "right"],
  },
  QuoteSlide: { fixed: ["quote", "attribution"], indexed: [], arrays: {}, containers: [] },
  BigStatSlide: { fixed: ["kicker", "title", "stats", "aside"], indexed: ["stat", "stat.label", "stat.note"], arrays: { stat: "stats" }, containers: ["stats", "aside"] },
  ChartSlide: { fixed: ["kicker", "title", "insight", "aside", "chart"], indexed: [], arrays: {}, containers: ["aside", "chart"] },
  ClosingSlide: { fixed: ["title", "subtitle", "contact"], indexed: [], arrays: {}, containers: [] },
  ImageSlide: { fixed: ["kicker", "title", "image", "caption"], indexed: [], arrays: {}, containers: ["image"] },
};

const sorted = (xs: readonly string[]) => [...xs].sort();

describe("layout schema", () => {
  test("the committed schema is what the generator reads from the layouts' types (no drift)", () => {
    const committed = readFileSync(join(import.meta.dir, "layout-schema.ts"), "utf8");
    expect(committed, "run `bun run packages/components/src/layout-schema-gen.ts`").toBe(layoutSchemaText());
  });

  test("the part names derived from it are the ones the layouts documented", () => {
    expect(sorted(Object.keys(LAYOUT_PARTS))).toEqual(sorted(Object.keys(BEFORE)));
    for (const [layout, want] of Object.entries(BEFORE)) {
      const got = LAYOUT_PARTS[layout]!;
      expect({ fixed: sorted(got.fixed), indexed: sorted(got.indexed), arrays: got.arrays, containers: sorted(got.containers) }, layout).toEqual({
        fixed: sorted(want.fixed),
        indexed: sorted(want.indexed),
        arrays: want.arrays,
        containers: sorted(want.containers),
      });
    }
  });

  test("every layout takes the free layer", () => {
    for (const [layout, schema] of Object.entries(LAYOUT_SCHEMA)) expect(schema.props.layer, layout).toEqual({ kind: "layer", required: false });
  });

  test("every list has bounds, a new item that fits its item kind, and a part around it", () => {
    for (const layout of Object.keys(LAYOUT_SCHEMA)) {
      for (const l of layoutLists(layout)) {
        expect(l.min, `${layout} ${l.path}`).toBeLessThanOrEqual(l.max);
        expect(l.container, `${layout} ${l.path}`).not.toBeNull();
        const v = l.newItem;
        if (typeof v === "string") expect(l.shorthand ?? (l.item.kind === "text" ? "text" : null), `${layout} ${l.path}`).not.toBeNull();
        else {
          expect(l.item.kind).toBe("object");
          if (l.item.kind !== "object") continue;
          for (const [k, f] of Object.entries(l.item.fields)) if (f.required) expect(Object.hasOwn(v as object, k), `${layout} ${l.path}: new item lacks ${k}`).toBe(true);
        }
      }
    }
  });

  test("the lists editors work on: bullets, a column's bullets, figures", () => {
    const pick = (layout: string) => layoutLists(layout).map((l) => ({ part: l.part, path: l.path, container: l.container, min: l.min, max: l.max, pieces: l.pieces }));
    expect(pick("BulletsSlide")).toEqual([{ part: "bullets", path: "bullets", container: "list", min: 1, max: 12, pieces: ["detail"] }]);
    expect(pick("TwoColumnSlide")).toEqual([
      { part: "left.bullets", path: "left.bullets", container: "left", min: 0, max: 8, pieces: ["detail"] },
      { part: "right.bullets", path: "right.bullets", container: "right", min: 0, max: 8, pieces: ["detail"] },
    ]);
    expect(pick("BigStatSlide")).toEqual([{ part: "stat", path: "stats", container: "stats", min: 1, max: 4, pieces: ["label", "note"] }]);
  });
});
