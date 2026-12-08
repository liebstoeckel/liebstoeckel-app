import { describe, expect, test } from "bun:test";
import { readLayer } from "@liebstoeckel/dev-server/edit";
import { LayerWriteError, layerLiteral, type LayerItemSpec } from "./layer";

const ITEMS: LayerItemSpec[] = [
  { id: "box", kind: "shape", x: 880, y: 430, w: 320, h: 104, shape: "rect", radius: "soft", weight: "thin", fill: "none", stroke: "accent" },
  { id: "note", kind: "text", x: 904, y: 452, w: 272, text: '**One list** in the source,\nin front of "the layout"', tone: "accent", step: 2, align: "center", look: "caption", bold: true },
  { id: "arrow", kind: "shape", x: 870, y: 470, w: -110, h: -70, shape: "arrow", behind: true },
  { id: "spark", kind: "image", x: 1104, y: 72, w: 96, src: { binding: "spark" }, alt: "", fit: "contain", focus: "50% 30%", zoom: 1.5 },
  { id: "c1", kind: "chart", x: 80, y: 460, w: 300, h: 200, chart: { binding: "BarChart" }, data: [{ label: "Q1", value: 12 }, { label: "Q2", value: 18.5 }] },
];

function slide(items: readonly LayerItemSpec[]): string {
  return `import { BulletsSlide } from "@liebstoeckel/components";
import spark from "../assets/spark.png";
import { BarChart } from "../charts/BarChart";

export default function S() {
  return (
    <BulletsSlide
      title="T"
      bullets={["a"]}
      layer={${layerLiteral(items)}}
    />
  );
}
`;
}

describe("the free layer writer", () => {
  test("writes items the hand editor reads back, one per line", () => {
    const src = slide(ITEMS);
    expect(src.split("\n").filter((l) => l.trim().startsWith("{ id:")).length).toBe(ITEMS.length);
    const doc = readLayer("slides/03-x.tsx", src);
    expect(doc && !("why" in doc)).toBe(true);
    if (!doc || "why" in doc) return;
    expect(doc.items.map((i) => [i.id, i.kind])).toEqual(ITEMS.map((i) => [i.id, i.kind]));
    const { kind: _k, src: _s, ...image } = ITEMS[3] as Extract<LayerItemSpec, { kind: "image" }>;
    expect(doc.items[3]!.src).toEqual({ ident: "spark", path: "assets/spark.png" });
    expect(doc.items[3]!.value).toMatchObject(image);
    expect(doc.items[4]!.chart?.ident).toBe("BarChart");
    expect(doc.items[4]!.value.data).toEqual([{ label: "Q1", value: 12 }, { label: "Q2", value: 18.5 }]);
    expect(doc.items[1]!.value.text).toBe('**One list** in the source,\nin front of "the layout"');
  });

  test("values are literals: text cannot become code", () => {
    const evil = "`${process.exit()}` }); require('x'); ({";
    const src = slide([{ id: "t", kind: "text", x: 0, y: 0, w: 10, text: evil }]);
    const doc = readLayer("slides/03-x.tsx", src);
    expect(doc && !("why" in doc) && doc.items[0]!.value.text).toBe(evil);
  });

  test("refuses names that are no import binding, and ids that are no short name", () => {
    expect(() => layerLiteral([{ id: "p", kind: "image", x: 0, y: 0, w: 1, src: { binding: "a.b()" }, alt: "" }])).toThrow(LayerWriteError);
    expect(() => layerLiteral([{ id: "p", kind: "chart", x: 0, y: 0, w: 1, chart: { binding: "eval" }, data: [] }])).toThrow(LayerWriteError);
    expect(() => layerLiteral([{ id: "../x", kind: "shape", x: 0, y: 0, w: 1, shape: "rect" }])).toThrow(LayerWriteError);
    expect(() => layerLiteral([{ id: "a", kind: "shape", x: Number.NaN, y: 0, w: 1, shape: "rect" }])).toThrow(LayerWriteError);
    expect(() => layerLiteral([{ id: "a", kind: "shape", x: 0, y: 0, w: 1, shape: "rect" }, { id: "a", kind: "shape", x: 0, y: 0, w: 1, shape: "rect" }])).toThrow(LayerWriteError);
  });
});
