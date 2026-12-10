// A walked slide coming back into the deck it was exported from. Untouched, its source stays
// byte for byte. A change of words within one literal of its code (or one span of an MDX
// slide's Markdown) patches that literal in the deck's own file, in its own form, and is kept
// only when the deck builds with it and the slide shows the new words in Chromium. On an MDX
// slide, a change that adds or removes a line (a new list item or paragraph) changes the
// Markdown's structure and is reported. Every other change (computed words, a change
// across literals, a move, a restyle, an item added or deleted) is reported by item id and
// kind, and the source is kept.
//
// Nothing the file carries is trusted on its own. Before anything is planned, the file's
// copy of the slide's source must hash to what it recorded, name the deck's own file for the
// slide, and the trace's literals must be exactly the literals the tracer reads from that
// source; a stretch must name one of them. A file that fails is refused as a whole.

import { createHash } from "node:crypto";
import type { CarriedSource } from "../model";
import type { ImportFinding, PatchCheck } from "../report";
import type { SlideRenderer } from "../source/model";
import { under } from "../ids";
import { walkSlides } from "../walk/capture";
import { lineCount, normalize, planPatch, textNodes, type Seg } from "./boxes";
import type { MarkedBuild } from "./export";
import type { Print, SlideTrace, TraceItem } from "./format";
import { findSpans, patchSpan } from "./mdx";
import { findLiterals, lineOf, patchLiteral, wordsProblem, type Literal } from "./tsx";

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Why a file's trace is refused: its copy of the source does not hash to what it
 *  recorded (`source-hash`), it names a file outside the deck or not the slide's own
 *  (`path`), its literals are not the source's (`literals`), or a stretch names a literal
 *  the source does not have (`literal-index`). */
export type MismatchReason = "source-hash" | "path" | "literals" | "literal-index";

export class TraceMismatch extends Error {
  constructor(
    readonly slide: string,
    readonly reason: MismatchReason,
    message: string,
  ) {
    super(message);
  }
}

/** One change on a walked slide between its trace and the file as it is now. */
export interface WalkedChange {
  item: string;
  kind: "text" | "moved" | "recolored" | "added" | "removed";
  /** For a text change: the words as written and as found. */
  before?: string;
  after?: string;
}

/** The changes between a walked slide as exported (its trace) and its items as the file
 *  holds them now, each by item id and kind, in the trace's order, added items last. */
export function walkedChanges(trace: SlideTrace, now: ReadonlyMap<string, Print>): WalkedChange[] {
  const out: WalkedChange[] = [];
  const known = new Set<string>();
  for (const it of trace.items) {
    known.add(it.id);
    const p = now.get(it.id);
    if (!p) {
      out.push({ item: it.id, kind: "removed" });
      continue;
    }
    if (p.geom !== it.geom) out.push({ item: it.id, kind: "moved" });
    if (p.look !== it.look) out.push({ item: it.id, kind: "recolored" });
    if (normalize(p.text ?? "") !== normalize(it.text ?? "")) out.push({ item: it.id, kind: "text", before: it.text ?? "", after: p.text ?? "" });
  }
  for (const id of now.keys()) if (!known.has(id)) out.push({ item: id, kind: "added" });
  return out;
}

/** A walked slide of the file, matched to its slide in the deck. */
export interface WalkedSlideIn {
  /** 1-based, in the file's order. */
  n: number;
  id: string;
  /** 0-based index of the slide in the deck's list. */
  index: number;
  /** The deck's own file for the slide (deck-relative) and its text, as the deck has them now. */
  deckFile: string | null;
  deckText: string | null;
  /** The source the file carries, and its trace. */
  carried: CarriedSource;
  trace: SlideTrace;
  /** The slide's items as the file holds them now. */
  now: Map<string, Print>;
}

/** Check what the file carries for a walked slide against the deck before anything is
 *  planned from it. Throws `TraceMismatch`. */
export async function checkTrace(dir: string, s: WalkedSlideIn): Promise<void> {
  const fail = (reason: MismatchReason, message: string): never => {
    throw new TraceMismatch(s.id, reason, `slide ${s.n} (${s.id}): ${message}`);
  };
  if (sha256(s.carried.text) !== s.carried.sha256) fail("source-hash", "the file's copy of the slide's source does not match its recorded hash");
  try {
    under(dir, ...s.carried.file.split("/"));
  } catch {
    fail("path", `the file names a slide source outside the deck (${JSON.stringify(s.carried.file.slice(0, 120))})`);
  }
  if (s.deckFile !== null && s.carried.file !== s.deckFile) fail("path", `the file names ${JSON.stringify(s.carried.file.slice(0, 120))} as the slide's source, and the deck's slide is ${s.deckFile}`);
  const t = s.trace;
  if ((t.tracer === "tsx-literals" || t.tracer === "mdx-spans") && t.lits.length) {
    let lits: Literal[];
    try {
      lits = t.tracer === "mdx-spans" ? await findSpans(s.carried.text, s.carried.file) : await findLiterals(s.carried.text, s.carried.file);
    } catch {
      lits = [];
    }
    const same = lits.length === t.lits.length && lits.every((l, i) => {
      const o = t.lits[i]!;
      return l.n === o.n && l.kind === o.kind && l.start === o.start && l.end === o.end && l.value === o.value;
    });
    if (!same) fail("literals", "the file's trace does not match the literals of the slide's source");
  } else if (t.lits.length) fail("literals", "the file's trace lists literals of a slide it did not trace");
  for (const it of t.items) for (const [, , lit] of it.segs ?? []) if (lit !== -1 && !t.lits[lit]) fail("literal-index", `the file's trace names a literal the slide's source does not have (item ${it.id})`);
}

/** What an import made of the walked slides: the findings, and the deck files to write. */
export interface WalkedOutcome {
  findings: ImportFinding[];
  /** Deck-relative path to its patched text. */
  write: Map<string, string>;
  /** The slides whose file is patched. */
  patched: Set<string>;
}

export interface SettleEnv {
  /** The deck folder. */
  dir: string;
  /** Shows the patched slide to check its words; without one (or without `visit`) no
   *  patch is taken (`patch_unverified`). */
  renderer?: SlideRenderer | null;
  /** The deck's in-memory build (default: the deck's own build). */
  build?: MarkedBuild;
}

const NEXT: Record<Exclude<WalkedChange["kind"], "text">, string> = {
  moved: "a slide drawn by code takes its places from its code: move it there",
  recolored: "a slide drawn by code takes its look from its code: change it there",
  added: "the slide's code draws what it shows: add it there",
  removed: "the slide's code draws what it shows: remove it there",
};

const CHECK_NEXT: Record<PatchCheck, string> = {
  patch_unverified: "no Chromium to check the patch: run `liebstoeckel doctor --install-chromium` and import again, or change the words by hand",
  build: "the deck did not build with the new words: change them by hand",
  show: "the slide did not show the new words: change them by hand",
  "read-back": "the new words do not fit the literal: change them by hand",
  characters: "a literal takes no line breaks, backslashes or entities from a file: change the words by hand",
  "same-literal": "two items changed the same words: change them by hand",
  empty: "every word of a literal was deleted: delete them in the code",
  "source-changed": "the deck changed the slide's code since the export: change the words there, or export again",
  structure: "a new line changes the Markdown's structure (a new list item or paragraph): add it in the slide's source",
};

/** Where a literal is in the deck, for a finding. */
const at = (file: string, text: string, l: Literal | undefined) => (l ? { source: { file, line: lineOf(text, l.start) } } : {});

/** The first literal a traced item's words come from. */
const firstLit = (it: TraceItem | undefined, lits: readonly Literal[]): Literal | undefined => {
  const seg = (it?.segs ?? []).find(([, , l]) => l >= 0);
  return seg ? lits[seg[2]] : undefined;
};

/** Settle the walked slides of an import: check every one, then report each change and
 *  patch, build and check what can be patched. Throws `TraceMismatch` before anything is
 *  planned when a file's trace or source does not hold. */
export async function settleWalked(slides: readonly WalkedSlideIn[], env: SettleEnv): Promise<WalkedOutcome> {
  for (const s of slides) await checkTrace(env.dir, s);
  const findings: ImportFinding[] = [];
  const write = new Map<string, string>();
  const patched = new Set<string>();
  for (const s of slides) {
    const changes = walkedChanges(s.trace, s.now);
    if (!changes.length) continue;
    const t = s.trace;
    const items = new Map(t.items.map((i) => [i.id, i]));
    const file = s.carried.file;
    const text = s.carried.text;
    const own = s.deckText !== null && sha256(s.deckText) === s.carried.sha256;
    type Want = { c: WalkedChange; lit: Literal; value: string; finding: ImportFinding };
    const wants: Want[] = [];
    for (const c of changes) {
      const it = items.get(c.item);
      if (c.kind !== "text") {
        findings.push({ slide: s.n, item: c.item, kind: c.kind, ...at(file, text, firstLit(it, t.lits)), next: NEXT[c.kind] });
        continue;
      }
      const mdx = t.tracer === "mdx-spans";
      if (mdx && lineCount(c.before ?? "") !== lineCount(c.after ?? "")) {
        findings.push({ slide: s.n, item: c.item, kind: "text-reverted", check: "structure", ...at(file, text, firstLit(it, t.lits)), next: CHECK_NEXT.structure });
        continue;
      }
      if (t.untraced || t.tracer === "none" || !it?.segs) {
        const why = t.untraced ? `the slide's words are not traced (${t.untraced})` : "its words are not traced to the slide's code";
        findings.push({ slide: s.n, item: c.item, kind: "text-computed", next: `${why}: change them in the slide's source` });
        continue;
      }
      const plan = planPatch(c.before ?? "", c.after ?? "", it.segs as Seg[], t.lits);
      if (!plan) continue;
      if ("refuse" in plan) {
        if (plan.refuse === "literal-index" || plan.refuse === "segment") throw new TraceMismatch(s.id, "literal-index", `slide ${s.n} (${s.id}): ${plan.why} (item ${c.item})`);
        const lit = firstLit(it, t.lits);
        if (plan.refuse === "computed") findings.push({ slide: s.n, item: c.item, kind: "text-computed", ...at(file, text, lit), next: mdx ? "its words do not come from the slide's Markdown as written (a component, an escape or an entity): change them in the slide's source" : "its words come from a prop passed on, data or an expression: change them where the code makes them" });
        else if (plan.refuse === "across") findings.push({ slide: s.n, item: c.item, kind: "text-across-literals", ...at(file, text, lit), next: mdx ? "the change crosses a mark (bold, a link, code) or spans two items of the Markdown: change it in the slide's source" : "the change spans words from more than one place in the code: change each place by hand" });
        else findings.push({ slide: s.n, item: c.item, kind: "text-reverted", check: "empty", ...at(file, text, lit), next: CHECK_NEXT.empty });
        continue;
      }
      const lit = t.lits[plan.lit]!;
      const finding: ImportFinding = { slide: s.n, item: c.item, kind: "text-reverted", ...at(file, text, lit), next: "" };
      findings.push(finding);
      wants.push({ c, lit, value: plan.value, finding });
    }
    if (!wants.length) continue;
    const refuse = (ws: readonly Want[], check: PatchCheck) => {
      for (const w of ws) Object.assign(w.finding, { kind: "text-reverted", check, next: CHECK_NEXT[check] });
    };
    // Only the deck's own file, as it was at the export, is ever patched.
    if (!own || !s.deckFile) {
      refuse(wants, "source-changed");
      continue;
    }
    const twice = new Set(wants.filter((w, i) => wants.findIndex((x) => x.lit.n === w.lit.n) !== i).map((w) => w.lit.n));
    refuse(wants.filter((w) => twice.has(w.lit.n)), "same-literal");
    // A span's words are checked as words: its own line breaks are the Markdown's, kept as they are.
    refuse(wants.filter((w) => !twice.has(w.lit.n) && wordsProblem(t.tracer === "mdx-spans" ? normalize(w.value) : w.value) !== null), "characters");
    const take = wants.filter((w) => !w.finding.check).sort((a, b) => b.lit.start - a.lit.start);
    if (!take.length) continue;
    let next = s.deckText!;
    try {
      for (const w of take) next = t.tracer === "mdx-spans" ? await patchSpan(next, file, w.lit, w.value) : await patchLiteral(next, file, w.lit, w.value);
    } catch {
      refuse(take, "read-back");
      continue;
    }
    const check = await shows(env, s, next, take.map((w) => w.value));
    if (check) {
      refuse(take, check);
      continue;
    }
    write.set(s.deckFile, next);
    patched.add(s.id);
    for (const w of take) Object.assign(w.finding, { kind: "text-patched", next: `the words are in the code now: check the slide in \`liebstoeckel dev\`` });
  }
  return { findings, write, patched };
}

/** Whether the deck built with the patched file shows each of the new words on the slide:
 *  null when it does, else the check that failed. */
async function shows(env: SettleEnv, s: WalkedSlideIn, patched: string, words: readonly string[]): Promise<PatchCheck | null> {
  if (!env.renderer?.visit) return "patch_unverified";
  let html: string;
  try {
    const build = env.build ?? (async (dir, overrides) => (await import("@liebstoeckel/build")).buildDeckWith(dir, { overrides }));
    html = await build(env.dir, new Map([[s.deckFile!, patched]]));
  } catch {
    return "build";
  }
  let cap;
  try {
    cap = (await walkSlides(env.renderer, [s.index], { plan: () => [], html })).get(s.index)?.capture;
  } catch {
    return "show";
  }
  if (!cap) return "show";
  const shown = new Set(textNodes(cap).map((x) => normalize(x.text)));
  return words.every((w) => shown.has(normalize(w))) ? null : "show";
}
