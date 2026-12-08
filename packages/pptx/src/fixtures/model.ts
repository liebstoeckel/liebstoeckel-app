// A deck model made by hand for the tests: every layout the components have, every item
// kind, every chart kind, the inline marks, notes, a hidden slide, sections, a slide
// background and a backdrop picture. Our own content only.

import { TEXT_TONES, type TextTone } from "@liebstoeckel/components/markup";
import type { BrandModel, ChartModel, DeckModel, LayoutModel, Picture, PlaceholderModel, TextStyle } from "../model";
import { pxToEmu } from "../emu";

/** Two small PNGs made for these tests (2x2 gold, 4x3 charcoal). */
export const PNG: Picture = {
  contentType: "image/png",
  data: Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM4ucj75CJvBggFADHuBtl0l8E1AAAAAElFTkSuQmCC"), (ch) => ch.charCodeAt(0)),
};
export const PNG2: Picture = {
  contentType: "image/png",
  data: Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGMQEOGDIwacHAAt8wJZrkq3ZAAAAABJRU5ErkJggg=="), (ch) => ch.charCodeAt(0)),
};

const r = (x: number, y: number, w: number, h: number) => ({ x: pxToEmu(x), y: pxToEmu(y), w: pxToEmu(w), h: pxToEmu(h) });

const tones = Object.fromEntries(TEXT_TONES.map((t, i) => [t, ((0x203040 + i * 0x0a0b0c) & 0xffffff).toString(16).toUpperCase().padStart(6, "0")])) as Record<TextTone, string>;
Object.assign(tones, { text: "E9E6D7", muted: "9DA28C", primary: "C9A24B", accent: "E0C580", accent2: "9CAE86" });

export const BRAND: BrandModel = {
  name: "test-brand",
  tones,
  bg: "10140E",
  surface: "1A2014",
  fonts: { heading: "Schibsted Grotesk", body: "Schibsted Grotesk", mono: "JetBrains Mono" },
  typeScale: { title: 56, body: 24, detail: 18, kicker: 14 },
};

const title: TextStyle = { size: 56, font: "heading", bold: true, color: { tone: "text" } };
const kicker: TextStyle = { size: 14, font: "body", bold: true, caps: true, color: { tone: "accent" } };
const lede: TextStyle = { size: 24, font: "body", color: { tone: "muted" } };
const point: TextStyle = { size: 26, font: "body", bullet: true };
const detail: TextStyle = { size: 18, font: "body", color: { tone: "muted" }, bullet: false };

const ph = (part: string, type: PlaceholderModel["type"], idx: number, frame: ReturnType<typeof r>, levels: PlaceholderModel["levels"], prompt?: string): PlaceholderModel => ({ part, type, idx, frame, levels, ...(prompt ? { prompt } : {}) });

export const LAYOUTS: LayoutModel[] = [
  { name: "TitleSlide", type: "title", placeholders: [ph("kicker", "body", 1, r(96, 200, 1088, 28), [kicker]), ph("title", "ctrTitle", 0, r(96, 240, 1088, 140), [title], "Title of your talk"), ph("subtitle", "subTitle", 2, r(96, 390, 1088, 60), [lede]), ph("byline", "body", 3, r(96, 600, 600, 30), [{ size: 18, font: "body" }])] },
  { name: "SectionSlide", type: "secHead", placeholders: [{ ...ph("title", "title", 0, r(96, 280, 1088, 100), [title]), anchor: "ctr" }, ph("subtitle", "body", 1, r(96, 390, 1088, 60), [lede])] },
  { name: "BulletsSlide", type: "obj", placeholders: [ph("kicker", "body", 1, r(96, 64, 1088, 28), [kicker]), ph("title", "title", 0, r(96, 100, 1088, 80), [{ ...title, size: 44 }]), ph("bullets", "body", 2, r(96, 210, 1088, 420), [point, detail])] },
  { name: "TwoColumnSlide", type: "twoObj", placeholders: [ph("title", "title", 0, r(96, 100, 1088, 70), [title]), ph("left", "body", 1, r(96, 200, 528, 400), [point, detail]), ph("right", "body", 2, r(656, 200, 528, 400), [point, detail])] },
  { name: "QuoteSlide", type: "cust", placeholders: [ph("quote", "body", 1, r(140, 200, 1000, 240), [{ size: 40, font: "heading", italic: true }]), ph("attribution", "body", 2, r(140, 470, 1000, 40), [{ size: 20, font: "body", color: { tone: "accent" } }])] },
  { name: "BigStatSlide", type: "cust", placeholders: [ph("title", "title", 0, r(96, 100, 1088, 70), [title]), ph("stat.0", "body", 1, r(96, 220, 700, 200), [{ size: 140, font: "heading", bold: true, color: { tone: "accent" } }]), ph("stat.0.label", "body", 2, r(96, 430, 700, 40), [lede])] },
  { name: "ChartSlide", type: "obj", placeholders: [ph("title", "title", 0, r(96, 100, 1088, 70), [title]), ph("chart", "chart", 1, r(96, 190, 760, 440), [lede]), ph("insight", "body", 2, r(890, 220, 294, 300), [lede])] },
  { name: "ImageSlide", type: "picTx", placeholders: [ph("image", "pic", 1, r(0, 0, 1280, 720), [lede]), ph("caption", "body", 2, r(96, 620, 1088, 40), [lede])] },
  { name: "ClosingSlide", type: "cust", placeholders: [ph("title", "title", 0, r(96, 260, 1088, 100), [title]), ph("subtitle", "body", 1, r(96, 370, 1088, 50), [lede]), ph("contact", "body", 2, r(96, 520, 1088, 30), [{ size: 18, font: "body", color: { tone: "accent" } }])] },
];

const chart = (kind: ChartModel["kind"], extra: Partial<ChartModel> = {}): ChartModel => ({
  kind,
  categories: ["Q1", "Q2", "Q3", "Q4"],
  series: [{ name: "value", values: [12, 18.5, null, 30], color: { tone: "viz-0" } }],
  axes: kind !== "donut" && kind !== "sparkline",
  legend: false,
  ...extra,
});

const p = (text: string, level: 0 | 1 = 0) => ({ level, runs: [{ text, marks: {} }] });

export function sampleModel(): DeckModel {
  return {
    id: "sample-deck",
    title: "A sample deck",
    brand: BRAND,
    backdrop: { color: { rgb: "10140E" }, picture: PNG2 },
    layouts: LAYOUTS,
    sections: [
      { name: "Opening", slides: ["01-title", "02-bullets"] },
      { name: "Numbers", slides: ["03-section", "04-chart", "05-stat", "06-free"] },
      { name: "Close", slides: ["07-two", "08-quote", "09-image", "10-closing", "11-carried"] },
    ],
    slides: [
      {
        id: "01-title",
        layout: "TitleSlide",
        parts: [
          { part: "kicker", content: { paragraphs: [p("Annual review")] } },
          { part: "title", content: { paragraphs: [p("State of the Anthill")] }, offset: -12.5 },
          { part: "subtitle", content: { paragraphs: [p("Growth & the road to two million.")] }, offset: 8 },
        ],
        items: [],
        hidden: false,
        notes: "Welcome everyone.\nOne minute of context.",
      },
      {
        id: "02-bullets",
        layout: "BulletsSlide",
        parts: [
          { part: "title", content: { paragraphs: [p("Three questions")] }, frame: r(120, 100, 1000, 80), style: { size: 48, color: { tone: "accent" }, align: "center" } },
          { part: "bullets", content: { paragraphs: [p("Where we grew"), p("Mostly in the north", 1), p("What we spent"), p("Where next")] } },
        ],
        items: [],
        hidden: false,
        notes: "",
      },
      { id: "03-section", layout: "SectionSlide", parts: [{ part: "title", content: { paragraphs: [p("The numbers")] } }], items: [], hidden: true, notes: "", background: { color: { tone: "primary-deep" } } },
      {
        id: "04-chart",
        layout: "ChartSlide",
        parts: [
          { part: "title", content: { paragraphs: [p("Foraging by quarter")] } },
          { part: "chart", content: { chart: chart("bar") } },
          { part: "insight", content: { paragraphs: [p("Q4 doubled Q1.")] } },
        ],
        items: [],
        hidden: false,
        notes: "",
      },
      {
        id: "05-stat",
        layout: "BigStatSlide",
        parts: [
          { part: "stat.0", content: { paragraphs: [p("1.8M")] } },
          { part: "stat.0.label", content: { paragraphs: [p("ants")] } },
        ],
        items: [{ kind: "chart", id: "trend", frame: r(820, 260, 364, 160), chart: chart("sparkline", { series: [{ name: "trend", values: [1, 3, 2, 5] }] }) }],
        hidden: false,
        notes: "",
      },
      {
        id: "06-free",
        layout: null,
        parts: [],
        items: [
          {
            kind: "text",
            id: "layer.t1",
            frame: r(80, 60, 700, 120),
            style: { size: 24, font: "body", color: { tone: "text" }, align: "start" },
            paragraphs: [
              {
                level: 0,
                runs: [
                  { text: "Free layer: ", marks: { bold: true } },
                  { text: "italic", marks: { italic: true } },
                  { text: ", ", marks: {} },
                  { text: "struck", marks: { strike: true } },
                  { text: ", ", marks: {} },
                  { text: "underlined", marks: { underline: true } },
                  { text: ", ", marks: {} },
                  { text: "a link", marks: { href: "https://liebstoeckel.app" } },
                  { text: ", ", marks: {} },
                  { text: "accent", marks: { tone: "accent" } },
                  { text: " and ", marks: {} },
                  { text: "viz", marks: { tone: "viz-2" } },
                  { text: ",\n", marks: {} },
                  { text: "big", marks: { step: 2 } },
                  { text: " ", marks: {} },
                  { text: "small", marks: { size: "sm" } },
                  { text: " ", marks: {} },
                  { text: "marked", marks: { highlight: "accent" } },
                  { text: " <&> \"quoted\"", marks: {} },
                ],
              },
            ],
          },
          { kind: "text", id: "layer.mono", frame: r(80, 200, 400, 40), style: { size: 20, font: "mono", italic: false }, paragraphs: [p("const x = 1")] },
          { kind: "shape", id: "layer.r1", frame: r(80, 260, 320, 180), shape: "rect", fill: null, stroke: { tone: "accent" }, weight: 2, radius: 12 },
          { kind: "shape", id: "layer.e1", frame: r(440, 260, 200, 200), shape: "ellipse", fill: { tone: "accent" }, stroke: null, weight: 4, radius: 0 },
          { kind: "shape", id: "layer.l1", frame: r(980, 380, -300, -140), shape: "arrow", fill: null, stroke: { tone: "text" }, weight: 4, radius: 0 },
          { kind: "shape", id: "layer.l2", frame: r(680, 500, 300, 0), shape: "line", fill: null, stroke: { rgb: "123456" }, weight: 8, radius: 0 },
          { kind: "picture", id: "layer.p1", frame: r(1000, 220, 160, 160), picture: PNG, alt: "A test picture" },
          { kind: "picture", id: "layer.p2", frame: r(1000, 420, 160, 90), picture: PNG, alt: "", crop: { l: 0, t: 12500, r: 0, b: 12500 } },
          { kind: "chart", id: "layer.c1", frame: r(80, 460, 300, 200), chart: chart("line", { series: [{ name: "north", values: [1, 2, 3, 4] }, { name: "south", values: [4, 3, null, 1], color: { tone: "viz-1" } }], legend: true }) },
          { kind: "chart", id: "layer.c2", frame: r(400, 460, 300, 200), chart: chart("area") },
          { kind: "chart", id: "layer.c3", frame: r(720, 520, 200, 160), chart: chart("donut", { pointColors: [{ tone: "viz-0" }, { tone: "viz-1" }, { tone: "viz-2" }, { tone: "viz-3" }] }) },
          { kind: "chart", id: "layer.c4", frame: r(940, 520, 300, 160), chart: chart("horizontal-bar") },
        ],
        hidden: false,
        notes: "A free layer slide.",
        background: { picture: PNG },
      },
      {
        id: "07-two",
        layout: "TwoColumnSlide",
        parts: [
          { part: "title", content: { paragraphs: [p("Before and after")] } },
          { part: "left", content: { paragraphs: [p("Before"), p("one", 1)] } },
          { part: "right", content: { paragraphs: [p("After")] } },
        ],
        items: [],
        hidden: false,
        notes: "",
      },
      {
        id: "08-quote",
        layout: "QuoteSlide",
        parts: [
          { part: "quote", content: { paragraphs: [{ level: 0, runs: [{ text: "We carry ", marks: {} }, { text: "fifty times", marks: { bold: true, tone: "primary" } }, { text: " our weight.", marks: {} }] }] } },
          { part: "attribution", content: { paragraphs: [p("The Queen")] } },
        ],
        items: [],
        hidden: false,
        notes: "",
      },
      { id: "09-image", layout: "ImageSlide", parts: [{ part: "image", content: { picture: PNG2, alt: "The hill" } }, { part: "caption", content: { paragraphs: [p("Our hill")] } }], items: [], hidden: false, notes: "" },
      { id: "10-closing", layout: "ClosingSlide", parts: [{ part: "title", content: { paragraphs: [p("Thank you")] } }, { part: "contact", content: { paragraphs: [{ level: 0, runs: [{ text: "queen@anthill.example", marks: { href: "mailto:queen@anthill.example" } }] }] } }], items: [], hidden: false, notes: "" },
      {
        id: "11-carried",
        layout: "BulletsSlide",
        parts: [],
        items: [],
        hidden: false,
        notes: "Built in code.",
        carried: { picture: PNG, why: "a slide built in code", source: { file: "slides/11-carried.tsx", sha256: "a".repeat(64), text: "export default function S() { return <Motion /> } // ]]> & <" } },
      },
    ],
  };
}
