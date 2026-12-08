// The deck's registry charts as native charts: which chart a component is (by the registry
// file its import names), and its rows as categories and series, with the brand's chart
// tones as the series colours.

import type { ChartKind, ChartModel, Color } from "../model";

/** The registry charts that are native charts, by their registry item and by the file
 *  stem the registry vendors them under. */
const BY_ITEM: Record<string, ChartKind> = {
  "bar-chart": "bar",
  "horizontal-bar-chart": "horizontal-bar",
  "line-chart": "line",
  "area-chart": "area",
  "donut-chart": "donut",
  sparkline: "sparkline",
};
const BY_STEM: Record<string, ChartKind> = {
  BarChart: "bar",
  HorizontalBarChart: "horizontal-bar",
  LineChart: "line",
  AreaChart: "area",
  DonutChart: "donut",
  Sparkline: "sparkline",
};

/** A chart's kind from its registry item name (`bar-chart`). */
export const chartKindOfItem = (item: string | null | undefined): ChartKind | null => (item && Object.hasOwn(BY_ITEM, item) ? BY_ITEM[item]! : null);

/** A chart's kind from the deck path its component is imported from (`charts/BarChart`),
 *  when it is one of the registry's own files with its own export. */
export function chartKindOfModule(path: string | null, exported: string): ChartKind | null {
  if (!path || !/(^|\/)charts\/[A-Za-z]+(\.tsx?)?$/.test(path)) return null;
  const stem = path.replace(/\.tsx?$/, "").split("/").pop()!;
  return stem === exported && Object.hasOwn(BY_STEM, stem) ? BY_STEM[stem]! : null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const label = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const viz = (i: number): Color => ({ tone: `viz-${i % 6}` as "viz-0" });

/** A chart's rows as a native chart; null when the rows are not the shape its kind takes. */
export function chartModel(kind: ChartKind, data: unknown): ChartModel | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  const base = { axes: kind !== "donut" && kind !== "sparkline", legend: kind === "line" || kind === "donut" };
  switch (kind) {
    case "bar":
    case "horizontal-bar":
    case "donut": {
      const rows = data.filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
      if (rows.length !== data.length) return null;
      const values = rows.map((r) => num(r.value));
      return {
        kind,
        ...base,
        categories: rows.map((r) => label(r.label)),
        series: [{ name: "value", values, color: viz(0) }],
        // Each bar and each segment takes the next chart colour, as the registry charts draw them.
        pointColors: rows.map((_, i) => viz(i)),
      };
    }
    case "area": {
      const rows = data.filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
      if (rows.length !== data.length) return null;
      return { kind, ...base, categories: rows.map((r) => label(r.x)), series: [{ name: "value", values: rows.map((r) => num(r.y)), color: { tone: "primary" } }] };
    }
    case "line": {
      const series = data.filter((r): r is { label?: unknown; points?: unknown } => !!r && typeof r === "object");
      if (series.length !== data.length) return null;
      const xs: Array<string | number> = [];
      for (const s of series) {
        if (!Array.isArray(s.points)) return null;
        for (const p of s.points as Array<Record<string, unknown>>) {
          const x = num(p?.x) ?? (typeof p?.x === "string" ? p.x : null);
          if (x !== null && !xs.includes(x)) xs.push(x);
        }
      }
      if (xs.every((x) => typeof x === "number")) (xs as number[]).sort((a, b) => a - b);
      return {
        kind,
        ...base,
        categories: xs.map(label),
        series: series.map((s, i) => {
          const at = new Map((s.points as Array<Record<string, unknown>>).map((p) => [p?.x as string | number, num(p?.y)]));
          return { name: label(s.label) || `series ${i + 1}`, values: xs.map((x) => at.get(x) ?? null), color: viz(i) };
        }),
      };
    }
    case "sparkline": {
      const values = data.map(num);
      if (values.some((v) => v === null)) return null;
      return { kind, ...base, categories: values.map((_, i) => String(i + 1)), series: [{ name: "trend", values, color: { tone: "accent" } }] };
    }
  }
}
