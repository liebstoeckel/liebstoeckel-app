// The parity check of the move to the document model: each old planner (copied here
// as it was) and its replacement at the editor's boundary run on the same request,
// and the results must be the same, splices and all. The old planners' tests call
// these, so every case they hold runs through both paths.

import { planEdit as oldPlanEdit, type EditCommit, type PlanContext } from "./old-plan";
import { planBlock as oldPlanBlock, type BlockAction, type BlockTarget } from "./old-blocks";
import { planLayout as oldPlanLayout, type LayoutChange, type LayoutContext, type LayoutTarget } from "./old-layout";
import { planBlockAction, planCommit, planDrag } from "../page-ops";

export const mismatches: string[] = [];

function same<T>(what: string, before: T, after: unknown): T {
  const a = JSON.stringify(before);
  const b = JSON.stringify(after);
  if (a !== b) {
    mismatches.push(`${what}\n  old: ${a}\n  new: ${b}`);
    throw new Error(`parity: ${what} differs\n  old: ${a}\n  new: ${b}`);
  }
  return before;
}

export function planEdit(ctx: PlanContext, commit: EditCommit) {
  return same("planEdit", oldPlanEdit(ctx, commit), planCommit(ctx as never, commit as never));
}

export function planBlock(ctx: PlanContext, target: BlockTarget, action: BlockAction) {
  return same("planBlock", oldPlanBlock(ctx, target, action), planBlockAction(ctx as never, target, action));
}

export function planLayout(ctx: LayoutContext, target: LayoutTarget, change: LayoutChange) {
  return same("planLayout", oldPlanLayout(ctx, target, change), planDrag(ctx as never, target, change));
}
