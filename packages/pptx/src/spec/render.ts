import type { DeckShape, SlideSpec } from "./types";
import { CHART_BINDINGS, SPARKLINE_BINDING } from "./charts";

/**
 * Deterministic spec -> source rendering. Every value from the spec lands in
 * the generated TSX as a JSON literal inside a JSX expression, never as
 * interpolated code, so spec content cannot inject source. The output is
 * ordinary deck source a human or agent can keep editing.
 */

/** A JSON literal, indented so it reads well inside the generated file. */
function js(value: unknown, indent: string): string {
  return JSON.stringify(value, null, 2)!.split("\n").join(`\n${indent}`);
}

/** One `name={<literal>}` JSX attribute line, or empty when the value is absent. */
function attr(name: string, value: unknown, indent = "      "): string {
  if (value === undefined) return "";
  return `${indent}${name}={${js(value, indent)}}\n`;
}

function notesBlock(notes?: string): string {
  if (!notes) return "";
  return `export const notes = (\n  <div>\n    <p>{${JSON.stringify(notes)}}</p>\n  </div>\n);\n\n`;
}

export interface RenderedSlide {
  /** Deck-relative path, like `slides/03-bullets.tsx`. */
  path: string;
  content: string;
  /** Registry items this slide needs vendored into the deck. */
  chartItems: string[];
  /** Import identifier used by main.tsx. */
  importName: string;
}

function componentName(i: number): string {
  return `Slide${String(i + 1).padStart(2, "0")}`;
}

export function renderSlide(slide: SlideSpec, i: number, ctx: { deck: Pick<DeckShape, "author" | "date">; sectionIndex: number }): RenderedSlide {
  const name = componentName(i);
  const nn = String(i + 1).padStart(2, "0");
  const file = (kind: string) => `slides/${nn}-${kind}.tsx`;
  const wrap = (imports: string, body: string, notes?: string) =>
    `${imports}\n\n${notesBlock(notes)}export default function ${name}() {\n  return (\n${body}\n  );\n}\n`;
  const layoutImport = (names: string[]) =>
    `import { ${names.join(", ")} } from "@liebstoeckel/components";`;

  switch (slide.layout) {
    case "title": {
      const body =
        `    <TitleSlide\n` +
        attr("kicker", slide.kicker) +
        attr("title", slide.title) +
        attr("subtitle", slide.subtitle) +
        attr("byline", ctx.deck.author) +
        attr("date", ctx.deck.date) +
        `    />`;
      return { path: file("title"), content: wrap(layoutImport(["TitleSlide"]), body, slide.notes), chartItems: [], importName: name };
    }
    case "section": {
      const body =
        `    <SectionSlide\n` +
        attr("index", ctx.sectionIndex) +
        attr("title", slide.title) +
        attr("subtitle", slide.subtitle) +
        `    />`;
      return { path: file("section"), content: wrap(layoutImport(["SectionSlide"]), body, slide.notes), chartItems: [], importName: name };
    }
    case "bullets": {
      const body =
        `    <BulletsSlide\n` +
        attr("kicker", slide.kicker) +
        attr("title", slide.title) +
        attr("bullets", slide.bullets) +
        `    />`;
      return { path: file("bullets"), content: wrap(layoutImport(["BulletsSlide"]), body, slide.notes), chartItems: [], importName: name };
    }
    case "two-column": {
      const body =
        `    <TwoColumnSlide\n` +
        attr("kicker", slide.kicker) +
        attr("title", slide.title) +
        attr("left", slide.left) +
        attr("right", slide.right) +
        `    />`;
      return { path: file("two-column"), content: wrap(layoutImport(["TwoColumnSlide"]), body, slide.notes), chartItems: [], importName: name };
    }
    case "quote": {
      const body =
        `    <QuoteSlide\n` +
        attr("quote", slide.quote) +
        attr("attribution", slide.attribution) +
        attr("role", slide.role) +
        `    />`;
      return { path: file("quote"), content: wrap(layoutImport(["QuoteSlide"]), body, slide.notes), chartItems: [], importName: name };
    }
    case "big-stat": {
      const spark = slide.trend ? SPARKLINE_BINDING : null;
      const aside = spark
        ? `      aside={\n        <${spark.component} id={"trend-${nn}"} data={${js(slide.trend, "        ")}} width={${spark.width}} height={${spark.height}} />\n      }\n`
        : "";
      const imports = spark
        ? `${layoutImport(["BigStatSlide"])}\nimport { ${spark.component} } from "${spark.module}";`
        : layoutImport(["BigStatSlide"]);
      const body =
        `    <BigStatSlide\n` +
        attr("kicker", slide.kicker) +
        attr("title", slide.title) +
        attr("stats", slide.stats) +
        aside +
        `    />`;
      return {
        path: file("big-stat"),
        content: wrap(imports, body, slide.notes),
        chartItems: spark ? [spark.item] : [],
        importName: name,
      };
    }
    case "chart": {
      const b = CHART_BINDINGS[slide.chart];
      const imports = `${layoutImport(["ChartSlide"])}\nimport { ${b.component} } from "${b.module}";`;
      const data = `const data = ${js(slide.data, "")};`;
      const body =
        `    <ChartSlide\n` +
        attr("kicker", slide.kicker) +
        attr("title", slide.title) +
        attr("insight", slide.insight) +
        `    >\n` +
        `      <${b.component} data={data} width={${b.width}} height={${b.height}} />\n` +
        `    </ChartSlide>`;
      return {
        path: file(`chart-${slide.chart}`),
        content: `${imports}\n\n${data}\n\n${notesBlock(slide.notes)}export default function ${name}() {\n  return (\n${body}\n  );\n}\n`,
        chartItems: [b.item],
        importName: name,
      };
    }
    case "closing": {
      const body =
        `    <ClosingSlide\n` +
        attr("title", slide.title) +
        attr("subtitle", slide.subtitle) +
        attr("contact", slide.contact) +
        attr("url", slide.url) +
        `    />`;
      return { path: file("closing"), content: wrap(layoutImport(["ClosingSlide"]), body, slide.notes), chartItems: [], importName: name };
    }
  }
}

export interface RenderedDeck {
  /** Deck-relative path -> content, slides plus main.tsx. */
  files: Record<string, string>;
  /** Unique registry items to vendor (charts, sparkline). */
  chartItems: string[];
}

export interface RenderDeckOptions {
  /** A baked custom brand (brands/<name>.ts) main.tsx should import and apply. */
  customBrand?: string;
}

export function renderDeck(spec: DeckShape, opts: RenderDeckOptions = {}): RenderedDeck {
  const files: Record<string, string> = {};
  const chartItems = new Set<string>();
  const rendered: RenderedSlide[] = [];
  let sectionIndex = 0;

  spec.slides.forEach((slide, i) => {
    if (slide.layout === "section") sectionIndex += 1;
    const r = renderSlide(slide, i, { deck: spec, sectionIndex });
    files[r.path] = r.content;
    for (const item of r.chartItems) chartItems.add(item);
    rendered.push(r);
  });

  const imports = rendered
    .map((r) => `import ${r.importName} from "./${r.path.replace(/\.tsx$/, "")}";`)
    .join("\n");
  const slideList = rendered.map((r) => r.importName).join(", ");
  // A custom theme is a baked brands/<name>.ts module (same shape as an org
  // brand) wired via brandThemes; otherwise a bundled brand id.
  const brandId = opts.customBrand ?? spec.brand ?? "liebstoeckel";
  const brandImport = opts.customBrand ? `import customBrand from "./brands/${opts.customBrand}";\n` : "";
  const brandThemesProp = opts.customBrand ? " brandThemes={[customBrand]}" : "";
  files["main.tsx"] = `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Present } from "@liebstoeckel/engine";
import "@liebstoeckel/theme/styles.css";
${brandImport}${imports}

// Hot-module boundary: a slide edit re-runs this entry into the SAME React root,
// so the deck keeps its state (current slide, step) across dev-server hot
// reloads instead of jumping back to slide 1. \`bun build\` compiles the
// hot.data access to a plain createRoot and erases accept() in built decks.
const root = (import.meta.hot.data.root ??= createRoot(document.getElementById("root")!));
root.render(
  <StrictMode>
    <Present title={${JSON.stringify(spec.title)}} brands={[${JSON.stringify(brandId)}]}${brandThemesProp} slides={[${slideList}]} />
  </StrictMode>,
);
import.meta.hot.accept();
`;

  return { files, chartItems: [...chartItems].sort() };
}
