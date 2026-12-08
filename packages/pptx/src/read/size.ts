// A text size read back as the inline mark that draws it.

import { stepPx, TEXT_SIZE_PX, TEXT_STEPS, type CharMarks, type TextSize, type TextStep } from "@liebstoeckel/components/markup";

/** A size read back as the mark that draws it over `base`: nothing, a step, or a size. */
export function sizeMarks(px: number, base: number): Pick<CharMarks, "size" | "step"> {
  if (Math.round(px) === Math.round(base)) return {};
  for (const st of TEXT_STEPS) if (st !== 0 && stepPx(base, st) === Math.round(px)) return { step: st as TextStep };
  for (const [k, v] of Object.entries(TEXT_SIZE_PX)) if (v === Math.round(px)) return { size: k as TextSize };
  let best: TextStep = 0;
  for (const st of TEXT_STEPS) if (Math.abs(stepPx(base, st) - px) < Math.abs(stepPx(base, best) - px)) best = st as TextStep;
  return best ? { step: best } : {};
}
