import { describe, expect, test } from "bun:test";
import { brands } from "./brands";
import { defineTheme, themeToCss } from "./defineTheme";
import { brandPalette, contrastRatio, derivedTones, MIN_CONTRAST, tintsOf } from "./palette";

describe("derived tones", () => {
  test("each bundled brand's tints and shades (snapshot)", () => {
    expect(Object.fromEntries(brands.map((b) => [b.name, derivedTones(b)]))).toMatchSnapshot();
  });

  test("text on a soft tint and a deep shade on the background read at 4.5:1 for every bundled brand", () => {
    for (const b of brands) {
      const d = derivedTones(b);
      for (const [name, v] of Object.entries(d)) {
        const ratio = name.endsWith("-soft") ? contrastRatio(b.colors.text, v) : contrastRatio(v, b.colors.bg);
        expect({ brand: b.name, name, ok: (ratio ?? 0) >= MIN_CONTRAST }).toEqual({ brand: b.name, name, ok: true });
      }
    }
  });

  test("a brand without a second accent gets no accent2 tones, and no chart colours without a chart palette", () => {
    const acme = brands.find((b) => b.name === "acme")!;
    const p = brandPalette(acme);
    expect(Object.keys(p)).toEqual(["text", "muted", "primary", "accent", "primary-soft", "primary-deep", "accent-soft", "accent-deep"]);
    expect(themeToCss(acme)).not.toContain("--brand-accent2-soft");
    expect(themeToCss(acme)).toContain("--brand-accent-soft:#");
  });

  test("the palette names every tone a full brand has", () => {
    const p = brandPalette(brands.find((b) => b.name === "liebstoeckel")!);
    expect(Object.keys(p)).toHaveLength(17);
    expect(new Set(Object.values(p).slice(0, 11)).size).toBe(11);
  });

  test("a tint keeps its colour's hue on a near-grey ground", () => {
    // A lime on a blue-black stays a green, not a blue.
    const t = tintsOf("#caff4d", "#08090c", "#f3f1ea")!;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(t.soft.slice(i, i + 2), 16));
    expect(g).toBeGreaterThan(b!);
    expect(g).toBeGreaterThan(r!);
  });

  test("colours it cannot read get nothing derived; other forms are read", () => {
    const named = defineTheme({ ...brands[0]!, name: "named", colors: { ...brands[0]!.colors, accent: "rebeccapurple", accent2: "var(--x)" } });
    expect(Object.keys(derivedTones(named))).toEqual(["primary-soft", "primary-deep"]);
    expect(tintsOf("rgb(201 162 75)", "#10140e", "#e9e6d7")).toEqual(tintsOf("#c9a24b", "#10140e", "#e9e6d7"));
    expect(tintsOf("oklch(0.7 0.12 85)", "#10140e", "#e9e6d7")).not.toBeNull();
    expect(contrastRatio("#000", "#fff")).toBeCloseTo(21, 5);
    expect(contrastRatio("nope", "#fff")).toBeNull();
  });

  test("a light brand: the tint is lighter than its colour, the shade darker", () => {
    const light = derivedTones(defineTheme({ ...brands[0]!, name: "light", colors: { ...brands[0]!.colors, bg: "#ffffff", text: "#111111", accent: "#2563eb" } }));
    expect(contrastRatio(light["accent-soft"]!, "#ffffff")!).toBeLessThan(1.6);
    expect(contrastRatio(light["accent-deep"]!, "#ffffff")!).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });
});
