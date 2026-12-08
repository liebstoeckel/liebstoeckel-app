// Native charts (ECMA-376 Part 1, 21.2: DrawingML charts) with their rows embedded as a
// workbook (Part 1, 18: SpreadsheetML), so the chart's data stays editable. The cached
// values in the chart are the same rows, so the chart draws without opening the workbook.
// Both written from the standard; the workbook is the smallest one the schema allows: one
// sheet, inline strings, no styles.

import type { BrandModel, ChartModel, Color } from "../model";
import { colorXml } from "../colors";
import { esc, XML_HEAD } from "../xml";
import { writeZip } from "../zip";
import { pxToSz } from "../emu";

const C_NS = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** A spreadsheet column's letters (0 -> A, 26 -> AA). */
export function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const fmtNum = (v: number): string => (Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(15))));

function strCache(ref: string, values: readonly string[]): string {
  return `<c:strRef><c:f>${esc(ref)}</c:f><c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join("")}</c:strCache></c:strRef>`;
}

function numCache(ref: string, values: ReadonlyArray<number | null>): string {
  return `<c:numRef><c:f>${esc(ref)}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${values
    .map((v, i) => (v === null ? "" : `<c:pt idx="${i}"><c:v>${fmtNum(v)}</c:v></c:pt>`))
    .join("")}</c:numCache></c:numRef>`;
}

// The registry charts' strokes: 2.5 px lines, 2 px gaps between donut segments.
const LINE_EMU = 23813;
const GAP_EMU = 19050;

function fill(c: Color | undefined, brand: BrandModel, line: boolean): string {
  if (!c) return "";
  const f = `<a:solidFill>${colorXml(c, brand)}</a:solidFill>`;
  return line ? `<c:spPr><a:ln w="${LINE_EMU}" cap="rnd">${f}<a:round/></a:ln></c:spPr>` : `<c:spPr>${f}</c:spPr>`;
}

/** An area as the registry draws it: its colour fading downwards under a line of it. */
function areaFill(c: Color | undefined, brand: BrandModel): string {
  if (!c) return "";
  const stop = (pos: number, alpha: number) => `<a:gs pos="${pos}">${colorXml({ ...c, alpha }, brand)}</a:gs>`;
  return `<c:spPr><a:gradFill rotWithShape="1"><a:gsLst>${stop(0, 0.45)}${stop(100000, 0)}</a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill><a:ln w="${LINE_EMU}" cap="rnd"><a:solidFill>${colorXml(c, brand)}</a:solidFill><a:round/></a:ln></c:spPr>`;
}

/** A donut segment: its colour, parted from the next by a line of the ground. */
function segmentFill(c: Color | undefined, brand: BrandModel): string {
  if (!c) return "";
  return `<c:spPr><a:solidFill>${colorXml(c, brand)}</a:solidFill><a:ln w="${GAP_EMU}"><a:solidFill>${colorXml({ rgb: brand.bg }, brand)}</a:solidFill></a:ln></c:spPr>`;
}

const SHEET = "Sheet1";

/** The chart part. */
export function chartXml(chart: ChartModel, brand: BrandModel, workbookRel: string, textPx: number): string {
  const n = chart.categories.length;
  const catRef = `${SHEET}!$A$2:$A$${n + 1}`;
  const series = chart.series
    .map((s, k) => {
      const col = colName(k + 1);
      const tx = `<c:tx>${strCache(`${SHEET}!$${col}$1`, [s.name])}</c:tx>`;
      const cat = `<c:cat>${strCache(catRef, chart.categories)}</c:cat>`;
      const val = `<c:val>${numCache(`${SHEET}!$${col}$2:$${col}$${n + 1}`, s.values)}</c:val>`;
      const head = `<c:idx val="${k}"/><c:order val="${k}"/>${tx}`;
      switch (chart.kind) {
        case "bar":
        case "horizontal-bar": {
          // A bar of its own colour (each bar the next chart colour) as a data point.
          const pts = k === 0 ? (chart.pointColors ?? []).map((pc, i) => `<c:dPt><c:idx val="${i}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/>${fill(pc, brand, false)}</c:dPt>`).join("") : "";
          return `<c:ser>${head}${fill(s.color, brand, false)}<c:invertIfNegative val="0"/>${pts}${cat}${val}</c:ser>`;
        }
        case "line":
          return `<c:ser>${head}${fill(s.color, brand, true)}<c:marker><c:symbol val="none"/></c:marker>${cat}${val}<c:smooth val="1"/></c:ser>`;
        // A sparkline is drawn as the registry draws it: a line over its fading area.
        case "sparkline":
        case "area":
          return `<c:ser>${head}${areaFill(s.color, brand)}${cat}${val}</c:ser>`;
        case "donut": {
          const pts = (chart.pointColors ?? []).map((pc, i) => `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/>${segmentFill(pc, brand)}</c:dPt>`).join("");
          return `<c:ser>${head}${fill(s.color, brand, false)}${pts}${cat}${val}</c:ser>`;
        }
      }
    })
    .join("");
  const ax = '<c:axId val="111111111"/><c:axId val="222222222"/>';
  let plot: string;
  switch (chart.kind) {
    case "bar":
    case "horizontal-bar":
      plot = `<c:barChart><c:barDir val="${chart.kind === "bar" ? "col" : "bar"}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="40"/>${ax}</c:barChart>`;
      break;
    case "line":
      plot = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>${ax}</c:lineChart>`;
      break;
    case "area":
    case "sparkline":
      plot = `<c:areaChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}${ax}</c:areaChart>`;
      break;
    case "donut":
      plot = `<c:doughnutChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/><c:holeSize val="62"/></c:doughnutChart>`;
      break;
  }
  const hide = chart.axes ? 0 : 1;
  // Axes as the registry draws them: small muted mono ticks, a faint base line, no grid.
  const tick = `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${pxToSz(10)}"><a:solidFill>${colorXml({ tone: "muted" }, brand)}</a:solidFill><a:latin typeface="${esc(brand.fonts.mono)}"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
  const baseLine = `<c:spPr><a:ln w="9525"><a:solidFill>${colorXml({ tone: "muted", alpha: 0.4 }, brand)}</a:solidFill></a:ln></c:spPr>`;
  const noLine = '<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>';
  const catPos = chart.kind === "horizontal-bar" ? "l" : "b";
  const valPos = chart.kind === "horizontal-bar" ? "b" : "l";
  const axes =
    chart.kind === "donut"
      ? ""
      : `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="${chart.kind === "horizontal-bar" ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="${hide}"/><c:axPos val="${catPos}"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${baseLine}${tick}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
        `<c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="${hide}"/><c:axPos val="${valPos}"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${noLine}${tick}<c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="${chart.kind === "area" || chart.kind === "line" || chart.kind === "sparkline" ? "midCat" : "between"}"/></c:valAx>`;
  // The donut's legend stands at its right, as the registry's does; a line chart's below.
  const legend = chart.legend ? `<c:legend><c:legendPos val="${chart.kind === "donut" ? "r" : "b"}"/><c:overlay val="0"/></c:legend>` : "";
  const txPr = `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${pxToSz(textPx)}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
  return (
    `${XML_HEAD}<c:chartSpace ${C_NS}><c:date1904 val="0"/><c:roundedCorners val="0"/>` +
    `<c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>${plot}${axes}<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr></c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr}` +
    `<c:externalData r:id="${workbookRel}"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`
  );
}

const enc = new TextEncoder();
const X_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const R_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** The chart's rows as a workbook: categories in column A, a series per column after it,
 *  names in row 1. */
export function workbookXlsx(chart: ChartModel): Uint8Array {
  const cell = (ref: string, v: string | number | null) =>
    v === null ? "" : typeof v === "number" ? `<c r="${ref}"><v>${fmtNum(v)}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  const rows: string[] = [];
  rows.push(`<row r="1">${cell("A1", "")}${chart.series.map((s, k) => cell(`${colName(k + 1)}1`, s.name)).join("")}</row>`);
  chart.categories.forEach((cat, i) => {
    const r = i + 2;
    rows.push(`<row r="${r}">${cell(`A${r}`, cat)}${chart.series.map((s, k) => cell(`${colName(k + 1)}${r}`, s.values[i] ?? null)).join("")}</row>`);
  });
  const files = [
    {
      name: "[Content_Types].xml",
      text: `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      text: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    { name: "xl/workbook.xml", text: `${XML_HEAD}<workbook ${X_NS} ${R_NS}><sheets><sheet name="${SHEET}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    {
      name: "xl/_rels/workbook.xml.rels",
      text: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    { name: "xl/worksheets/sheet1.xml", text: `${XML_HEAD}<worksheet ${X_NS}><sheetData>${rows.join("")}</sheetData></worksheet>` },
  ];
  return writeZip(files.map((f) => ({ name: f.name, data: enc.encode(f.text) })));
}
