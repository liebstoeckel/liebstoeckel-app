import { describe, expect, test } from "bun:test";
import { readBuilds, readTransition, resolveTimingRefs, timingRefsByKey, timingXml, transitionOfDeck, transitionXml, type Build } from "./animation";
import { sampleModel } from "./fixtures/model";
import type { DeckModel, Item } from "./model";
import { readPptx } from "./read";
import { writePptx } from "./write/deck";
import { openZip, writeZip } from "./zip";
import { parseXml } from "./xml";

const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const el = (xml: string) => parseXml(xml.replace(/^<(p:\w+)/, `<$1 ${P}`));

/** One click group of a timing, as another application writes it: `effects` in it. */
const click = (effects: string, cond = '<p:cond delay="indefinite"/>') => `<p:par><p:cTn id="3" fill="hold"><p:stCondLst>${cond}</p:stCondLst><p:childTnLst><p:par><p:cTn id="4" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${effects}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
const effect = (spid: number, o: { preset?: number; cls?: string; node?: string; target?: string } = {}) =>
  `<p:par><p:cTn id="5" presetID="${o.preset ?? 10}" presetClass="${o.cls ?? "entr"}" presetSubtype="0" fill="hold" nodeType="${o.node ?? "clickEffect"}"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="6" dur="1" fill="hold"/><p:tgtEl>${o.target ?? `<p:spTgt spid="${spid}"/>`}</p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par>`;
const timing = (clicks: string, extra = "") => el(`<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${clicks}</p:childTnLst></p:cTn></p:seq>${extra}</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`);
const steps = (r: ReturnType<typeof readBuilds>) => ("steps" in r ? [...r.steps] : r.other);

describe("transitions", () => {
  test("the deck's presets: fade and slide map, none is a cut, blur, zoom and code are dropped", () => {
    expect(transitionOfDeck(null)).toEqual({ model: { kind: "fade" } });
    expect(transitionOfDeck("fade")).toEqual({ model: { kind: "fade" } });
    expect(transitionOfDeck("slide")).toEqual({ model: { kind: "push" } });
    expect(transitionOfDeck("none")).toEqual({});
    // An unknown name is the engine's default fade, as the deck draws it.
    expect(transitionOfDeck("wobble")).toEqual({ model: { kind: "fade" } });
    for (const n of ["blur", "zoom", { code: true as const }]) expect(transitionOfDeck(n).dropped).toBeString();
  });

  test("written and read back; the push comes in from the right, as the deck's slide does", () => {
    expect(transitionXml(undefined)).toBe("");
    for (const kind of ["fade", "push"] as const) expect(readTransition(el(transitionXml({ kind })))).toEqual({ model: { kind } });
    expect(transitionXml({ kind: "push" })).toContain('<p:push dir="l"/>');
  });

  test("another application's forms: the duration's extension block, a push without a side", () => {
    const alt = parseXml(`<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ${P}><mc:Choice xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" Requires="p14"><p:transition spd="slow" p14:dur="1000"><p:push dir="l"/></p:transition></mc:Choice><mc:Fallback><p:transition spd="slow"><p:push dir="l"/></p:transition></mc:Fallback></mc:AlternateContent>`);
    expect(readTransition(alt)).toEqual({ model: { kind: "push" } });
    expect(readTransition(el('<p:transition><p:push/></p:transition>'))).toEqual({ model: { kind: "push" } });
    // A transition element without an effect is a cut.
    expect(readTransition(el('<p:transition spd="slow"/>'))).toEqual({ model: undefined });
  });

  test("the others are named, to be kept and reported", () => {
    for (const [xml, words] of [
      ['<p:transition><p:wipe dir="r"/></p:transition>', "the wipe transition"],
      ['<p:transition><p:push dir="u"/></p:transition>', "the push transition from another side"],
      ['<p:transition><p:fade thruBlk="1"/></p:transition>', "the fade transition through black"],
      ['<p:transition advTm="3000"><p:fade/></p:transition>', "the fade transition that moves on by itself"],
    ] as const) expect(readTransition(el(xml))).toEqual({ other: words });
  });
});

describe("builds", () => {
  const builds: Build[] = [
    { spid: 4, step: 1, element: "sp" },
    { spid: 7, step: 2, element: "graphicFrame" },
    { spid: 5, step: 2, element: "other" },
    { spid: 9, step: 3, element: "sp" },
  ];

  test("one click per step, its shapes fading in together, read back as the same steps", () => {
    const xml = timingXml(builds);
    expect(xml.match(/delay="indefinite"/g)).toHaveLength(3);
    expect(xml.match(/nodeType="clickEffect"/g)).toHaveLength(3);
    expect(xml.match(/nodeType="withEffect"/g)).toHaveLength(1);
    expect(xml).toContain('<p:bldP spid="4" grpId="0" animBg="1"/>');
    expect(xml).toContain('<p:bldGraphic spid="7" grpId="0"><p:bldAsOne/></p:bldGraphic>');
    // Every time node has its own id.
    const ids = [...xml.matchAll(/<p:cTn id="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(steps(readBuilds(el(xml)))).toEqual([[4, 1], [7, 2], [5, 2], [9, 3]]);
    expect(timingXml([])).toBe("");
  });

  test("appear and fade entrances of whole shapes, on clicks, map", () => {
    expect(steps(readBuilds(timing(click(effect(3, { preset: 1 }) + effect(4, { node: "withEffect" })) + click(effect(6)))))).toEqual([[3, 1], [4, 1], [6, 2]]);
  });

  test("anything else does not, and says why", () => {
    const cases: Array<[ReturnType<typeof timing>, string]> = [
      [timing(click(effect(3, { cls: "exit" }))), "exit animations"],
      [timing(click(effect(3, { cls: "emph", preset: 8 }))), "emphasis animations"],
      [timing(click(effect(3, { cls: "path", preset: 0 }))), "motion paths"],
      [timing(click(effect(3, { preset: 2 }))), "entrance animations other than appear and fade"],
      [timing(click(effect(3, { node: "afterEffect" }))), "animations that start after another"],
      [timing(click(effect(3), '<p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond>')), "animations that start on their own"],
      [timing(click(effect(3, { target: '<p:spTgt spid="3"><p:txEl><p:pRg st="0" end="0"/></p:txEl></p:spTgt>' }))), "animations of a shape's text by paragraph, or of its background alone"],
      [timing(click(effect(3)) + click(effect(3))), "a shape animated more than once"],
      [timing(click(effect(3)), '<p:seq concurrent="1" nextAc="seek"><p:cTn id="9" nodeType="interactiveSeq"/></p:seq>'), "animations a click on a shape starts"],
    ];
    for (const [t, why] of cases) expect(steps(readBuilds(t))).toBe(why);
  });
});

describe("kept animations name their shapes by what they became", () => {
  test("by key while kept, by the new ids when written; a missing shape drops them", () => {
    const xml = '<p:timing><p:spTgt spid="12"/><p:bldP spid="12"/><p:spTgt spid="15"/></p:timing>';
    const keyed = timingRefsByKey(xml, new Map([[12, "layer.n1"], [15, "title"]]));
    expect(keyed).toBe('<p:timing><p:spTgt spid="lst:layer.n1"/><p:bldP spid="lst:layer.n1"/><p:spTgt spid="lst:title"/></p:timing>');
    // One shape that became nothing: the ids stay as they were.
    expect(timingRefsByKey(xml, new Map([[12, "layer.n1"]]))).toBe(xml);
    expect(resolveTimingRefs(keyed, [{ item: "title", shape: 2 }, { item: "layer.n1", shape: 3 }])).toBe('<p:timing><p:spTgt spid="3"/><p:bldP spid="3"/><p:spTgt spid="2"/></p:timing>');
    expect(resolveTimingRefs(keyed, [{ item: "title", shape: 2 }])).toBe("");
  });
});

/** The sample deck's free layer slide with steps on some items. */
function withSteps(): DeckModel {
  const model = sampleModel();
  const free = model.slides.find((s) => s.id === "06-free")!;
  const step: Record<string, number> = { "layer.r1": 1, "layer.e1": 1, "layer.l1": 2, "layer.p1": 3, "layer.c1": 3 };
  free.items = free.items.map((it): Item => (step[it.id] ? { ...it, reveal: step[it.id] } : it));
  model.slides.forEach((s, i) => (s.transition = i % 3 === 0 ? { kind: "fade" } : i % 3 === 1 ? { kind: "push" } : undefined));
  return model;
}

describe("a deck model's steps and transitions through a file", () => {
  test("come back as they went", () => {
    const model = withSteps();
    const { deck } = readPptx(writePptx(model).bytes);
    const revealOf = (d: DeckModel) => d.slides.map((s) => s.items.flatMap((i) => (i.reveal ? [[i.id, i.reveal]] : [])));
    expect(revealOf(deck)).toEqual(revealOf(model));
    expect(deck.slides.map((s) => s.transition)).toEqual(model.slides.map((s) => s.transition));
    expect(deck.slides.every((s) => !s.slideXml?.timing && !s.slideXml?.transition)).toBe(true);
  });

  test("animations of another application's that the deck does not show are kept and go out on the shapes they named", () => {
    const bytes = writePptx(sampleModel()).bytes;
    const zip = openZip(bytes);
    const part = "ppt/slides/slide6.xml";
    const src = new TextDecoder().decode(zip.read(part));
    // The ids of two shapes on the slide, and an exit of the first, an entrance of the second.
    const ids = [...src.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => Number(m[1]));
    const [a, b] = [ids[2]!, ids[4]!];
    const foreignTiming = timingXmlOf(click(effect(a, { cls: "exit" })) + click(effect(b)));
    // Without the manifest: a file from elsewhere; its shapes renumbered, as another
    // application may save them.
    const edited = src.replace("</p:sld>", `${foreignTiming}</p:sld>`).replace(/<p:cNvPr id="(\d+)"/g, (_m, n: string) => `<p:cNvPr id="${Number(n) + 100}"`).replace(/spid="(\d+)"/g, (_m, n: string) => `spid="${Number(n) + 100}"`);
    const file = writeZip(zip.names.filter((n) => !n.startsWith("customXml/")).map((name) => ({ name, data: name === part ? new TextEncoder().encode(edited) : zip.read(name) })));
    const read = readPptx(file);
    const slide = read.deck.slides[5]!;
    expect(read.report.slides[5]!.dropped).toEqual(["exit animations"]);
    expect(slide.items.some((i) => i.reveal)).toBe(false);
    expect(slide.slideXml?.timing?.xml).toMatch(/spid="lst:[^"]+"/);
    // Written again: the timing names the shapes the writer numbered, the same two.
    const again = new TextDecoder().decode(openZip(writePptx(read.deck).bytes).read(part));
    const named = (xml: string, spid: string) => new RegExp(`<p:cNvPr id="${spid}" name="([^"]*)"`).exec(xml)?.[1];
    const targets = [...again.matchAll(/<p:spTgt spid="(\d+)"\/>/g)].map((m) => m[1]!);
    expect(targets.map((t) => named(again, t))).toEqual([String(a + 100), String(b + 100)].map((t) => named(edited, t)));
  });
});

const timingXmlOf = (clicks: string) => `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${clicks}</p:childTnLst></p:cTn></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
