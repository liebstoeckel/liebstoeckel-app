// The per-kind rules: which element kinds, styles and fonts stay native safely, and which go
// to a picture straight away, before the export's self-check looks at the slide. Pure.
//
// The rules are learned outside the package, by a loop that measures each walked slide of a
// corpus in another application that opens .pptx files (DeckCraft) and turns the worst
// differing node into a picture until the slide passes. Every node the walk makes native has
// features (its kind, its font, its size, its marks, a shape's geometry and paint), and after
// that loop each node has an outcome: still native, turned into a picture, absorbed (a group
// around it was turned), or lost to the floor (its slide became one picture). A feature's rule
// is `picture` when the loop turned more than half of the nodes that have it, and at least
// MIN_PICTURES of them; otherwise `native`. Nodes absorbed or lost to the floor say nothing
// about their own kind and are counted beside, not in, the decision. A rule checked by hand in
// another application may be set the other way (`override`, with why); its counts stay.
//
// The rules are data (`rules.json` beside this file), with the counts behind each rule,
// sorted, with nothing that changes between runs: the same corpus gives the same bytes.

import type { WalkNode } from "./types";
import { placed } from "./region";
import rulesData from "./rules.json" with { type: "json" };

/** A feature's rule needs at least this many nodes turned before it sends nodes to a picture. */
export const MIN_PICTURES = 2;

export type Outcome = "native" | "picture" | "absorbed" | "floor";

export interface Rule {
  feature: string;
  rule: "native" | "picture";
  native: number;
  picture: number;
  absorbed: number;
  floor: number;
  /** Set by hand against the counts, with why (a check in another application). */
  override?: string;
}

/** A rule decided by hand: the feature, the rule it gets, and why. */
export interface RuleOverride {
  feature: string;
  rule: Rule["rule"];
  why: string;
}

export interface Rules {
  /** What the rules were learned from: decks and slides walked, the threshold. */
  corpus: { decks: string[]; slides: number; threshold: number };
  rules: Rule[];
}

/** A family without its CSS quotes and the `Variable` suffix of a variable font's name. */
export const familyKey = (f: string): string => f.replace(/["']/g, "").replace(/\s+variable$/i, "").trim();

/** A text size's bucket in canvas pixels. */
export function sizeBucket(px: number): string {
  if (px < 16) return "lt16";
  if (px < 32) return "16-31";
  if (px < 64) return "32-63";
  return "64+";
}

/** A node's features. Groups and pictures: their kind only (a picture has none: it is one). */
export function features(n: WalkNode): string[] {
  if (n.kind === "picture") return [];
  if (n.kind === "group") return ["group"];
  if (n.kind === "shape") {
    const out = ["shape", `shape/geom:${n.geom.kind}`, `shape/fill:${n.fill.kind}`];
    if (n.stroke.kind !== "none" && n.weight > 0) out.push("shape/stroke");
    const alphas = [n.fill, n.stroke].flatMap((p) => (p.kind === "solid" ? [p.alpha] : p.kind === "none" ? [] : p.stops.map((s) => s.alpha)));
    if (alphas.some((a) => a < 1)) out.push("shape/translucent");
    return out;
  }
  const runs = n.paragraphs.flatMap((p) => p.runs).filter((r) => r.text.trim());
  const out = new Set<string>(["text", `text/size:${sizeBucket(Math.max(n.size, ...runs.map((r) => r.size)))}`]);
  for (const r of runs) {
    out.add(`text/font:${familyKey(r.family)}`);
    if (r.bold) out.add("text/bold");
    if (r.italic) out.add("text/italic");
    if (r.caps) out.add("text/caps");
    if (r.spacing) out.add("text/spacing");
    if (r.alpha < 1) out.add("text/translucent");
    if (r.underline || r.strike) out.add("text/decoration");
  }
  if (n.paragraphs.some((p) => p.bullet)) out.add("text/bullets");
  if (n.paragraphs.length > 1 || n.paragraphs.some((p) => p.runs.some((r) => r.text.includes("\n")))) out.add("text/lines");
  if (n.align !== "l") out.add(`text/align:${n.align}`);
  return [...out].sort();
}

/** One node's outcome in a loop log: its features and what became of it. */
export interface NodeOutcome {
  features: string[];
  outcome: Outcome;
}

/** Rules from the outcomes of every slide's nodes, with the overrides decided by hand.
 *  Deterministic: sorted by feature. */
export function deriveRules(outcomes: readonly NodeOutcome[], corpus: Rules["corpus"], overrides: readonly RuleOverride[] = []): Rules {
  const by = new Map<string, Rule>();
  for (const o of outcomes) {
    for (const f of o.features) {
      const r = by.get(f) ?? { feature: f, rule: "native" as const, native: 0, picture: 0, absorbed: 0, floor: 0 };
      r[o.outcome]++;
      by.set(f, r);
    }
  }
  const set = new Map(overrides.map((o) => [o.feature, o]));
  const rules = [...by.values()].map((r): Rule => {
    const o = set.get(r.feature);
    return o ? { ...r, rule: o.rule, override: o.why } : { ...r, rule: r.picture >= MIN_PICTURES && r.picture > r.native ? "picture" : "native" };
  });
  rules.sort((a, b) => (a.feature < b.feature ? -1 : a.feature > b.feature ? 1 : 0));
  return { corpus: { decks: [...corpus.decks].sort(), slides: corpus.slides, threshold: corpus.threshold }, rules };
}

/** The rules as the bytes committed: two-space JSON, a newline at the end. */
export const rulesJson = (r: Rules): string => `${JSON.stringify(r, null, 2)}\n`;

/** The nodes the rules send to a picture straight away, outermost first: a group whose
 *  feature says so is taken whole (its children are not asked); a leaf by any of its
 *  features. With the feature that decided. */
export function ruledPictures(nodes: readonly WalkNode[], rules: Rules): Array<{ path: number[]; feature: string }> {
  const picture = new Set(rules.rules.filter((r) => r.rule === "picture").map((r) => r.feature));
  const out: Array<{ path: number[]; feature: string }> = [];
  let inside: number[] | null = null;
  for (const p of placed(nodes)) {
    if (inside && p.path.length > inside.length && inside.every((k, j) => p.path[j] === k)) continue;
    inside = null;
    const hit = features(p.node).find((f) => picture.has(f));
    if (!hit) continue;
    out.push({ path: p.path, feature: hit });
    if (p.node.kind === "group") inside = p.path;
  }
  return out;
}

/** The rules the export applies: learned over the corpus, shipped with the package. */
export const RULES: Rules = rulesData as Rules;
