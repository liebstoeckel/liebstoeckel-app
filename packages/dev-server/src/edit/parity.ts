// Parity between the old planners and the op set: every case of the old planners'
// tests runs through both, and the op path must give the same splices (and refuse
// where the planner refused). Kept only until the planners are retired.

import { expect } from "bun:test";
import { findRich, pickRich, planRich as oldRich, type RichChange } from "./rich";
import { planPart as oldPart, type PartChange } from "./parts";
import { planFigure as oldFigure } from "./figure";
import { planPicture as oldPicture, type PictureChange, type PictureTarget } from "./image";
import type { PlanContext } from "./plan";
import { planOp, planOps, type Op } from "./model/ops";
import { planPictureChange } from "./model/picture";
import { stringPath } from "./model/text";

/** Ops for a rich change on a path. */
function richOps(path: string, shown: string, changes: readonly RichChange[]): Op[] {
  return changes.map((c): Op => {
    if (c.op === "text") return { op: "text", path, value: c.now, was: shown };
    if (c.op === "mark") return { op: "mark", path, from: c.a, to: c.b, mark: c.mark, value: c.on };
    if (c.op === "link") return { op: "mark", path, from: c.a, to: c.b, mark: "link", value: c.href };
    if (c.tone !== undefined && c.size === undefined) return { op: "mark", path, from: c.a, to: c.b, mark: "tone", value: c.tone };
    if (c.size !== undefined && c.tone === undefined) return { op: "mark", path, from: c.a, to: c.b, mark: "size", value: c.size };
    // A tone and a size at once: two marks.
    return { op: "mark", path, from: c.a, to: c.b, mark: "tone", value: c.tone ?? null };
  });
}

export const planRich: typeof oldRich = (file, src, target, changes) => {
  const old = oldRich(file, src, target, changes);
  const s = pickRich(findRich(file, src, target.shown, target.part), target.nth, target.of);
  if (typeof s === "string") return old;
  const both = changes.flatMap((c) => (c.op === "style" && c.tone !== undefined && c.size !== undefined ? [{ ...c, size: undefined }, { ...c, tone: undefined }] : [c]));
  const r = planOps(file, src, richOps(stringPath(s.path), target.shown, both));
  expect(r.ok).toBe(old.ok);
  if (old.ok && r.ok) expect(r.splices).toEqual(old.splices);
  return old;
};

export const planPart: typeof oldPart = (file, src, name, change) => {
  const old = oldPart(file, src, name, change);
  const r = planOp(file, src, { op: "override", path: name as string, patch: change as Exclude<PartChange, { kind: "figure" }> });
  expect(r.ok).toBe(old.ok);
  if (old.ok && r.ok) expect(r.splices).toEqual(old.splices);
  return old;
};

export const planFigure: typeof oldFigure = (file, src, name, typed) => {
  const old = oldFigure(file, src, name, typed);
  const r = planOp(file, src, { op: "set", path: `${String(name)}.figure`, value: typed });
  expect(r.ok).toBe(old.ok);
  if (old.ok && r.ok) expect(r.splices).toEqual(old.splices);
  return old;
};

export const planPicture: typeof oldPicture = (ctx: PlanContext, target: PictureTarget, change: PictureChange) => {
  const old = oldPicture(ctx, target, change);
  const file = ctx.slide.file;
  const src = file ? ctx.read(file) : null;
  if (!file || src === null) return old;
  let r;
  if (target.kind === "part" && target.part === "image") {
    const key = change.kind === "path" ? "src" : change.kind;
    const value = change.kind === "alt" ? change.alt : change.kind === "fit" ? change.fit : change.kind === "focus" ? { x: change.x, y: change.y } : change.to;
    r = planOp(file, src, { op: "set", path: `image.${key}`, value });
  } else r = planPictureChange(file, src, target, change);
  expect(r.ok).toBe(old.ok);
  if (old.ok && r.ok) expect(r.splices).toEqual(old.splices);
  return old;
};
