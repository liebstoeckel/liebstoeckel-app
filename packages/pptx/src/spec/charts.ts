import type { ChartKind } from "./types";

/** How a spec chart kind binds to a vendored registry chart: which item to
 *  scaffold, what it exports, and the geometry that fits the ChartSlide frame. */
export interface ChartBinding {
  item: string;
  component: string;
  /** Module path relative to a slide file in `slides/`. */
  module: string;
  width: number;
  height: number;
}

export const CHART_BINDINGS: Record<ChartKind, ChartBinding> = {
  bar: { item: "bar-chart", component: "BarChart", module: "../charts/BarChart", width: 620, height: 440 },
  "horizontal-bar": {
    item: "horizontal-bar-chart",
    component: "HorizontalBarChart",
    module: "../charts/HorizontalBarChart",
    width: 620,
    height: 420,
  },
  line: { item: "line-chart", component: "LineChart", module: "../charts/LineChart", width: 640, height: 440 },
  area: { item: "area-chart", component: "AreaChart", module: "../charts/AreaChart", width: 640, height: 440 },
  donut: { item: "donut-chart", component: "DonutChart", module: "../charts/DonutChart", width: 520, height: 440 },
};

/** The sparkline used by big-stat trend asides, vendored the same way. */
export const SPARKLINE_BINDING: ChartBinding = {
  item: "sparkline",
  component: "Sparkline",
  module: "../charts/Sparkline",
  width: 520,
  height: 180,
};
