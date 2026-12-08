// The file's theme as a brand: a proposal written as the deck's own brand file (its colours
// from the colour scheme, its fonts from the font scheme), one of the bundled brands when the
// file names one and still holds its colours, or the bundled brand nearest to it when asked.
// A font outside the catalog the theme bundles stays named, falls back to the viewer's
// system fonts, and is reported.

import { TEXT_TONES, type TextTone } from "@liebstoeckel/components/markup";
import { brands, type Theme } from "@liebstoeckel/theme";
import type { BrandModel } from "../model";
import { brandModel } from "../source/brand";

/** The families the theme bundles a webfont for, by their name without "Variable". */
const CATALOG: Record<string, { css: string; kind: "sans" | "serif" | "mono" }> = {
  "schibsted grotesk": { css: "Schibsted Grotesk Variable", kind: "sans" },
  "hanken grotesk": { css: "Hanken Grotesk Variable", kind: "sans" },
  fraunces: { css: "Fraunces Variable", kind: "serif" },
  "jetbrains mono": { css: "JetBrains Mono Variable", kind: "mono" },
};

const FALLBACK = { sans: "system-ui, sans-serif", serif: "Georgia, serif", mono: "ui-monospace, monospace" } as const;

/** A family as a CSS font list: the catalog's webfont, or the family with system fallbacks. */
export function fontCss(family: string, role: "sans" | "mono"): { css: string; inCatalog: boolean } {
  const key = family.replace(/\s+Variable$/i, "").trim().toLowerCase();
  const hit = CATALOG[key];
  if (hit) return { css: `"${hit.css}", ${FALLBACK[hit.kind]}`, inCatalog: true };
  const safe = family.replace(/["\\\n\r]/g, "").slice(0, 100) || "sans-serif";
  return { css: `"${safe}", ${FALLBACK[role]}`, inCatalog: false };
}

const hex = (v: string) => `#${v.toLowerCase()}`;
const rgb = (h: string) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
const dist = (a: string, b: string) => rgb(a).reduce((s, v, i) => s + (v - rgb(b)[i]!) ** 2, 0);

/** Whether a bundled brand is what the file's theme still holds (its colours unchanged). */
export function sameBrand(file: BrandModel, theme: Theme): boolean {
  const ours = brandModel(theme);
  const keys: TextTone[] = ["text", "muted", "primary", "accent"];
  return ours.bg === file.bg && keys.every((k) => ours.tones[k] === file.tones[k]);
}

/** The bundled brand nearest to the file's colours. */
export function nearestBrand(file: BrandModel): Theme {
  const keys: TextTone[] = ["text", "primary", "accent"];
  let best = brands[0]!;
  let d = Infinity;
  for (const t of brands) {
    const m = brandModel(t);
    const score = dist(m.bg, file.bg) * 2 + keys.reduce((s, k) => s + dist(m.tones[k], file.tones[k]), 0);
    if (score < d) {
      d = score;
      best = t;
    }
  }
  return best;
}

export const bundledBrand = (name: string): Theme | null => brands.find((t) => t.name === name) ?? null;

/** A brand id from a name: lower case, digits and hyphens. */
export function brandId(name: string): string {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return /^[a-z0-9][a-z0-9-]*$/.test(id) ? id : "imported";
}

const luminance = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

/** The brand file for a proposal: a `defineTheme` module of plain tokens. */
export function brandSource(name: string, b: BrandModel): { source: string; fonts: Array<{ family: string; inCatalog: boolean }> } {
  const heading = fontCss(b.fonts.heading, "sans");
  const body = fontCss(b.fonts.body, "sans");
  const mono = fontCss(b.fonts.mono === "monospace" ? "JetBrains Mono" : b.fonts.mono, "mono");
  const t = b.tones;
  const theme: Theme = {
    name,
    colors: {
      bg: hex(b.bg),
      surface: hex(b.surface),
      text: hex(t.text),
      muted: hex(t.muted),
      primary: hex(t.primary),
      accent: hex(t.accent),
      accent2: hex(t.accent2),
      onPrimary: luminance(t.primary) > 0.4 ? "#000000" : "#ffffff",
    },
    fonts: { heading: heading.css, body: body.css, mono: mono.css },
    viz: (["viz-0", "viz-1", "viz-2", "viz-3", "viz-4", "viz-5"] as const).filter((k) => TEXT_TONES.includes(k)).map((k) => hex(t[k])),
  };
  const source =
    `// The brand of an imported presentation: its theme's colours and fonts, as a proposal.\n` +
    `// Adjust the tokens freely; the deck presents in it through <Present brandThemes>.\n` +
    `import { defineTheme } from "@liebstoeckel/theme";\n\n` +
    `export default defineTheme(${JSON.stringify(theme, null, 2)});\n`;
  const fonts = [
    { family: b.fonts.heading, inCatalog: heading.inCatalog },
    { family: b.fonts.body, inCatalog: body.inCatalog },
  ].filter((f, i, all) => all.findIndex((g) => g.family === f.family) === i);
  return { source, fonts };
}
