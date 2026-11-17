// The parity check of the move to the document model: each old planner (copied here
// as it was) and its replacement through the ops run on the same request, and the
// results must be the same, splices and all. The old planners' tests call these,
// so every case they hold runs through both paths.

import { planComponentEdit as oldComponentEdit, type ComponentContext, type ComponentEdit, type ComponentRef } from "./old-components";
import { planSlideAction as oldSlideAction, type EntryContext, type SlideAction } from "./old-entry";
import { planInsert as oldInsert, type InsertContext, type InsertPart } from "./old-insert";
import { findComponents, inspectComponent, COMPONENT_WORDS, type CatalogEntry } from "../components";
import { componentEditOp, componentPath, planOps, planEntryOp, slideActionOp, planInsertOp, blockPathAt } from "../model";

export type { ComponentContext, ComponentEdit, ComponentRef, EntryContext, SlideAction, InsertContext, InsertPart };

const CODE: Record<string, string> = { "from-code": "code", "too-much": "bounds" };
const code = (c: string) => CODE[c] ?? c;

function same(what: string, before: unknown, after: unknown): void {
  const a = JSON.stringify(before);
  const b = JSON.stringify(after);
  if (a !== b) throw new Error(`parity: ${what} differs\n  old: ${a}\n  new: ${b}`);
}

type Old = { ok: true; changes: unknown[] } | { ok: false; refusal: { code: string; words: string } };
const refusalOf = (o: Old) => (o.ok ? null : { code: code(o.refusal.code), words: o.refusal.words });

export function planComponentEdit(ctx: ComponentContext, ref: ComponentRef, edit: ComponentEdit) {
  const old = oldComponentEdit(ctx, ref, edit);
  const src = ctx.slideFile === ref.file ? ctx.read(ref.file) : null;
  const path = src === null ? null : componentPath(ref.file, src, ctx.catalog as CatalogEntry[], ref);
  let now: { changes: unknown[] } | { code: string; words: string };
  if (src === null || path === null) now = { code: "stale", words: COMPONENT_WORDS.stale };
  else {
    const c = findComponents(ref.file, src, ctx.catalog as CatalogEntry[]).find((x) => x.from === ref.from && x.tag === ref.tag)!;
    const p = planOps(ref.file, src, [componentEditOp(path, inspectComponent(c, src), edit)], { catalog: ctx.catalog as CatalogEntry[] });
    now = p.ok ? { changes: p.splices.length ? [{ file: ref.file, splices: p.splices }] : [] } : { code: p.code, words: p.words };
  }
  same(`component ${JSON.stringify(edit).slice(0, 80)}`, old.ok ? { changes: old.changes } : refusalOf(old as Old), now);
  return old;
}

export function planSlideAction(ctx: EntryContext, action: SlideAction) {
  const old = oldSlideAction(ctx, action);
  const p = planEntryOp(ctx, slideActionOp(action));
  same(`slide ${JSON.stringify(action)}`, old.ok ? { changes: old.changes, focus: old.focus } : refusalOf(old as Old), p.ok ? { changes: p.changes, focus: p.selection.slides[0] } : { code: p.code, words: p.words });
  return old;
}

export function planInsert(ctx: InsertContext, part: InsertPart) {
  const old = oldInsert(ctx, part);
  const file = ctx.files[ctx.slide];
  const src = file ? ctx.read(file) : null;
  const after = ctx.after && file && ctx.after.file === file && src !== null ? blockPathAt(src, ctx.after) : null;
  const p = planInsertOp({ entry: ctx.entry, read: ctx.read, exists: ctx.exists, files: ctx.files, slide: ctx.slide }, { op: "insert", list: "slide", after, value: part });
  same(`insert ${JSON.stringify(part).slice(0, 80)}`, old.ok ? { changes: old.changes, focus: old.focus, needs: old.needs } : refusalOf(old as Old), p.ok ? { changes: p.changes, focus: p.focus, needs: p.needs } : { code: p.code, words: p.words });
  return old;
}
