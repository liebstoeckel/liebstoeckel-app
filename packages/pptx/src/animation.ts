// Steps and transitions both ways. A slide's steps (the free layer's `reveal`) are the
// file's on-click entrance builds, in the same order, each a fade; a slide's transition is
// the file's fade or push. Written from ECMA-376 Part 1 (PresentationML 19.5, animation, and
// 19.3.1.50, transitions), with no element of an extension.
//
// The reverse maps only what the deck can show as it is: a sequence of on-click entrances,
// each one appearing or fading in a whole shape that became an item. A slide whose sequence
// holds anything else (an exit, an emphasis, a motion path, text by paragraph, a trigger, an
// effect that starts on its own or after another) keeps it as it came, for the export, and
// the report says the deck does not show it.

import type { SlideTransitionModel } from "./model";
import { attr, kid, kids, path, type XmlEl } from "./xml";

// ---- the deck's names ----

/** The deck's transition presets the engine knows (`<Present transition>`, a slide's
 *  `transition` export). */
export const DECK_TRANSITIONS = ["fade", "blur", "slide", "zoom", "none"] as const;

/** What a deck's transition becomes in the file: a fade or a push, nothing for a cut, or
 *  `dropped` (in words) for one the file has no equivalent for. `name` is the preset a slide
 *  or the deck names, `code` when it is set in code (a spec of its own), null when nothing
 *  sets one (the engine's default fade). An unknown name is the default, as the engine
 *  draws it. */
export function transitionOfDeck(name: string | null | { code: true }): { model?: SlideTransitionModel; dropped?: string } {
  if (name && typeof name === "object") return { dropped: "a transition of the deck's own (Motion variants), which the file format has no equivalent for" };
  const n = name !== null && (DECK_TRANSITIONS as readonly string[]).includes(name) ? name : "fade";
  if (n === "fade") return { model: { kind: "fade" } };
  if (n === "slide") return { model: { kind: "push" } };
  if (n === "none") return {};
  return { dropped: `the ${n} transition, which the file format has no equivalent for` };
}

/** The deck's preset for a transition of the model: `fade`, `slide`, or `none` for none. */
export const deckTransition = (t: SlideTransitionModel | undefined): "fade" | "slide" | "none" => (!t ? "none" : t.kind === "push" ? "slide" : "fade");

// ---- transitions in the file ----

/** A slide's transition element (`p:transition`). Its speed is the format's fast one: the
 *  deck's fade and push take a third and a half of a second. */
export function transitionXml(t: SlideTransitionModel | undefined): string {
  if (!t) return "";
  return t.kind === "push" ? '<p:transition spd="fast"><p:push dir="l"/></p:transition>' : '<p:transition spd="fast"><p:fade/></p:transition>';
}

/** What a slide's transition reads as: a mapped one, or the name of one the deck does not
 *  show. `el` is the slide's `p:transition`, or the markup-compatibility block holding one
 *  (another application writes its duration in an extension that way; the transition in
 *  it is the same). */
export function readTransition(el: XmlEl): { model: SlideTransitionModel | undefined } | { other: string } {
  let tr: XmlEl | undefined = el;
  if (el.name !== "p:transition") {
    const choice = kids(el).find((k) => k.name.endsWith(":Choice"));
    const fallback = kids(el).find((k) => k.name.endsWith(":Fallback"));
    tr = kid(choice, "p:transition") ?? kid(fallback, "p:transition");
  }
  if (!tr) return { other: "a transition" };
  const effects = kids(tr).filter((k) => k.name !== "p:extLst");
  const name = effects[0]?.name.replace(/^[\w.-]+:/, "") ?? "cut";
  const label = `the ${name} transition`;
  // A slide that moves on by itself (a timing) or not on a click is more than a transition.
  if (attr(tr, "advTm") !== undefined || attr(tr, "advClick") === "0" || attr(tr, "advClick") === "false") return { other: `${label} that moves on by itself` };
  // No effect, on a click: a cut, the deck's "none".
  if (effects.length === 0) return { model: undefined };
  if (effects.length !== 1) return { other: effects.some((e) => e.name === "p:sndAc") ? `${label} with a sound` : label };
  const e = effects[0]!;
  if (e.name === "p:fade" && attr(e, "thruBlk") !== "1" && attr(e, "thruBlk") !== "true") return { model: { kind: "fade" } };
  if (e.name === "p:push" && (attr(e, "dir") ?? "l") === "l") return { model: { kind: "push" } };
  if (e.name === "p:push") return { other: `the push transition from another side` };
  if (e.name === "p:fade") return { other: "the fade transition through black" };
  return { other: label };
}

// ---- builds in the file ----

/** One shape's build: its id on the slide, the step it shows on (1 for the first click),
 *  and what element it is (a shape with text builds its background with it; a chart or a
 *  table builds as one graphic). */
export interface Build {
  spid: number;
  step: number;
  element: "sp" | "graphicFrame" | "other";
}

/** A fade-in effect of one shape: its visibility set, then the fade (preset 10, entrance). */
function effectXml(spid: number, first: boolean, id: () => number): string {
  const tgt = `<p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl>`;
  return (
    `<p:par><p:cTn id="${id()}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="${first ? "clickEffect" : "withEffect"}"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>` +
    `<p:set><p:cBhvr><p:cTn id="${id()}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>${tgt}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>` +
    `<p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${id()}" dur="350"/>${tgt}</p:cBhvr></p:animEffect>` +
    "</p:childTnLst></p:cTn></p:par>"
  );
}

/** A slide's timing: its main sequence, one click per step, each step's shapes fading in
 *  together in the order given; and the build list. Empty without builds. */
export function timingXml(builds: readonly Build[]): string {
  if (!builds.length) return "";
  let n = 0;
  const id = () => ++n;
  const steps = [...new Set(builds.map((b) => b.step))].sort((a, b) => a - b);
  const root = id();
  const seq = id();
  const clicks = steps
    .map((step) => {
      const outer = id();
      const inner = id();
      const effects = builds
        .filter((b) => b.step === step)
        .map((b, k) => effectXml(b.spid, k === 0, id))
        .join("");
      return `<p:par><p:cTn id="${outer}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${inner}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${effects}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
    })
    .join("");
  const bld = builds
    .map((b) => (b.element === "sp" ? `<p:bldP spid="${b.spid}" grpId="0" animBg="1"/>` : b.element === "graphicFrame" ? `<p:bldGraphic spid="${b.spid}" grpId="0"><p:bldAsOne/></p:bldGraphic>` : ""))
    .join("");
  return (
    `<p:timing><p:tnLst><p:par><p:cTn id="${root}" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>` +
    `<p:seq concurrent="1" nextAc="seek"><p:cTn id="${seq}" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${clicks}</p:childTnLst></p:cTn>` +
    '<p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>' +
    `</p:childTnLst></p:cTn></p:par></p:tnLst>${bld ? `<p:bldLst>${bld}</p:bldLst>` : ""}</p:timing>`
  );
}

/** Entrance effects the deck shows: appear (preset 1) and fade (preset 10). */
const ENTRANCES = new Set(["1", "10"]);

/** The steps a slide's timing gives its shapes, by shape id (1 for the first click), when
 *  every effect of it is one the deck shows; else why not, in words. */
export function readBuilds(timing: XmlEl): { steps: Map<number, number> } | { other: string } {
  const root = path(timing, "p:tnLst", "p:par", "p:cTn");
  if (!root || attr(root, "nodeType") !== "tmRoot") return { other: "animations of a form the reader does not know" };
  const top = kids(kid(root, "p:childTnLst"));
  const seqs = top.filter((k) => k.name === "p:seq");
  if (top.length !== seqs.length) return { other: "sound or video that plays with the slide" };
  if (seqs.length === 0) return { steps: new Map() };
  const main = seqs.find((s) => attr(kid(s, "p:cTn"), "nodeType") === "mainSeq");
  if (seqs.length > 1 || !main) return { other: "animations a click on a shape starts" };
  const steps = new Map<number, number>();
  let step = 0;
  for (const click of kids(path(main, "p:cTn", "p:childTnLst"))) {
    const outer = kid(click, "p:cTn");
    const conds = kids(kid(outer, "p:stCondLst"), "p:cond");
    if (click.name !== "p:par" || conds.length !== 1 || attr(conds[0], "delay") !== "indefinite" || attr(conds[0], "evt") !== undefined) return { other: "animations that start on their own" };
    step++;
    const groups = kids(kid(outer, "p:childTnLst"));
    if (groups.length !== 1) return { other: "animations that start after another" };
    for (const effect of kids(path(groups[0], "p:cTn", "p:childTnLst"))) {
      const ctn = kid(effect, "p:cTn");
      if (effect.name !== "p:par" || !ctn) return { other: "animations of a form the reader does not know" };
      const node = attr(ctn, "nodeType");
      if (node !== "clickEffect" && node !== "withEffect") return { other: "animations that start after another" };
      if (attr(ctn, "presetClass") !== "entr") return { other: attr(ctn, "presetClass") === "exit" ? "exit animations" : attr(ctn, "presetClass") === "path" ? "motion paths" : "emphasis animations" };
      if (!ENTRANCES.has(attr(ctn, "presetID") ?? "")) return { other: "entrance animations other than appear and fade" };
      if (kid(ctn, "p:iterate")) return { other: "text that comes in word by word or letter by letter" };
      // Every behaviour of the effect targets one whole shape.
      const targets = new Set<string>();
      let whole = true;
      const walk = (el: XmlEl): void => {
        for (const k of kids(el)) {
          if (k.name === "p:tgtEl") {
            const sp = kid(k, "p:spTgt");
            if (!sp || kids(sp).length) whole = false;
            else targets.add(attr(sp, "spid") ?? "");
          } else walk(k);
        }
      };
      walk(ctn);
      if (!whole) return { other: "animations of a shape's text by paragraph, or of its background alone" };
      if (targets.size !== 1) return { other: "animations of a form the reader does not know" };
      const spid = Number([...targets][0]);
      if (!Number.isInteger(spid) || steps.has(spid)) return { other: "a shape animated more than once" };
      steps.set(spid, step);
    }
  }
  // A paragraph build named in the build list without effects of its own is still a build.
  for (const b of kids(kid(timing, "p:bldLst"))) {
    if (b.name === "p:bldP" && attr(b, "build") && attr(b, "build") !== "whole") return { other: "animations of a shape's text by paragraph, or of its background alone" };
  }
  return { steps };
}

// ---- animations kept as they came ----

const SPID = /(\sspid\s*=\s*)(["'])([^"']*)\2/g;

/** Animations kept from another application's file name their shapes by the shapes' ids in
 *  that file, which the writer gives anew: the kept XML names them by the item or part each
 *  became instead (`spid="lst:layer.n3"`), when every one became something. */
export function timingRefsByKey(xml: string, keyOf: ReadonlyMap<number, string>): string {
  let all = true;
  const out = xml.replace(SPID, (m, head: string, q: string, v: string) => {
    const key = keyOf.get(Number(v));
    if (!/^\d+$/.test(v) || key === undefined || !/^[\w.-]{1,96}$/.test(key)) {
      all = false;
      return m;
    }
    return `${head}${q}lst:${key}${q}`;
  });
  return all ? out : xml;
}

/** Kept animations with the shapes they name as the writer numbered them; empty when one of
 *  them is no longer on the slide (an animation of a missing shape breaks the file). */
export function resolveTimingRefs(xml: string, shapes: ReadonlyArray<{ item: string; shape: number }>): string {
  const ids = new Map<string, number>();
  for (const s of shapes) if (!ids.has(s.item)) ids.set(s.item, s.shape);
  let missing = false;
  const out = xml.replace(SPID, (m, head: string, q: string, v: string) => {
    if (!v.startsWith("lst:")) return m;
    const id = ids.get(v.slice(4));
    if (id === undefined) missing = true;
    return `${head}${q}${id ?? 0}${q}`;
  });
  return missing ? "" : out;
}
