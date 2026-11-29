import { describe, expect, test } from "bun:test";
import { LAYOUT_SCHEMA } from "@liebstoeckel/components/markup";
import { applySplices } from "../splice";
import corpus from "./fixtures/assistant-slides.json";
import { galleryLayouts, layoutSlideText } from "./new-slide";
import { planOp } from "./ops";
import { placeholdersOf, placeholderWords, slidePlaceholders } from "./placeholder";
import { readSlide } from "./read";
import { missingTexts } from "./add-text";

const CHART = { element: "<BarChart data={[]} />", name: "BarChart" };
/** A new slide of every layout the gallery offers, as it writes one. */
const fresh = (layout: string) => layoutSlideText(layout, galleryLayouts().find((g) => g.layout === layout)!.chart ? CHART : null)!.replaceAll("__NAME__", "S").replace("__CHART__", "./chart");

const apply = (src: string, op: Parameters<typeof planOp>[2]) => {
  const p = planOp("slides/s.tsx", src, op);
  if (!p.ok) throw new Error(p.words);
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error("splices do not fit");
  return r.text;
};

describe("a text that still holds its layout's words", () => {
  test("every text of a new slide from the gallery, in every layout, holds its placeholder", () => {
    const layouts = galleryLayouts().map((g) => g.layout);
    expect(layouts.length).toBe(Object.keys(LAYOUT_SCHEMA).length);
    for (const layout of layouts) {
      const src = fresh(layout);
      const doc = readSlide("slides/s.tsx", src)!;
      // Every text the new slide writes (a heading, a point, a column's heading, a figure's label).
      const texts = doc.nodes.filter((n) => n.range && !n.why && ((n.kind === "text" && typeof n.value === "string") || (n.kind === "item" && n.text))).map((n) => n.path);
      expect(texts.length, layout).toBeGreaterThan(0);
      expect(placeholdersOf(doc).map((p) => p.path), layout).toEqual(texts);
    }
  });

  test("typing over the words takes the mark off; marks in the text do not hide the words", () => {
    const src = fresh("BulletsSlide");
    expect(placeholderWords("slides/s.tsx", src)).toBe("Title");
    const typed = apply(src, { op: "text", path: "title", value: "Our plan", was: "Title" });
    expect(slidePlaceholders("slides/s.tsx", typed).map((p) => p.path)).toEqual(["bullets.0", "bullets.1", "bullets.2"]);
    expect(placeholderWords("slides/s.tsx", typed)).toBe("First point");
    const bold = src.replace(`title="Title"`, `title="**Title**"`);
    expect(slidePlaceholders("slides/s.tsx", bold).map((p) => p.path)).toContain("title");
  });

  test("a new item's words and an added text's words count, in any place of the list", () => {
    const src = fresh("BigStatSlide");
    const more = apply(src, { op: "insert", list: "stat", index: 1 });
    expect(slidePlaceholders("slides/s.tsx", more)).toContainEqual({ path: "stat.1.label", text: "New figure" });
    const bullets = apply(apply(fresh("BulletsSlide"), { op: "insert", list: "bullets", index: 0 }), { op: "insert", attr: "kicker" });
    const paths = slidePlaceholders("slides/s.tsx", bullets);
    expect(paths).toContainEqual({ path: "bullets.0", text: "New point" });
    expect(paths).toContainEqual({ path: "kicker", text: "A word above the title" });
    // Every text a layout can add starts with words that count as its placeholder.
    for (const layout of Object.keys(LAYOUT_SCHEMA)) {
      const doc = readSlide("slides/s.tsx", fresh(layout))!;
      for (const m of missingTexts(doc)) {
        const added = apply(fresh(layout), { op: "insert", attr: m.attr });
        expect(slidePlaceholders("slides/s.tsx", added).map((p) => p.path), `${layout} ${m.attr}`).toContain(m.path);
      }
    }
  });

  test("slides the assistant wrote hold none", () => {
    for (const [name, src] of Object.entries(corpus as Record<string, string>)) expect(slidePlaceholders(`slides/${name}`, src), name).toEqual([]);
  });
});

describe("Present's check", () => {
  test("names the slides that still hold a layout's words, with their first words, and leaves out skipped ones", async () => {
    const { deckPlaceholders, placeholderLine } = await import("./placeholder");
    const files: Record<string, string> = { "a.tsx": fresh("BulletsSlide"), "b.tsx": apply(fresh("TitleSlide"), { op: "text", path: "title", value: "Real", was: "Title of your talk" }), "c.tsx": fresh("QuoteSlide") };
    const real = apply(files["b.tsx"]!, { op: "text", path: "subtitle", value: "Also real", was: "What it is about, in one line" });
    files["b.tsx"] = real;
    const found = deckPlaceholders(["a.tsx", "b.tsx", null, "c.tsx"], (f) => files[f] ?? null);
    expect(found).toEqual([{ slide: 0, words: "Title" }, { slide: 3, words: "The words you quote" }]);
    expect(placeholderLine(found[1]!)).toBe('Slide 4 still says "The words you quote".');
    expect(deckPlaceholders(["a.tsx", "b.tsx", null, "c.tsx"], (f) => files[f] ?? null, [true, false, false, false])).toEqual([{ slide: 3, words: "The words you quote" }]);
  });
});
