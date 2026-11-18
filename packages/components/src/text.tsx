import type { ReactNode } from "react";
import { highlightOf, highlightVar, stepOf, stepPx, stepScale, TEXT_SIZE_PX, TONE_VAR, toneOf, type HighlightTone, type TextSize, type TextStep, type TextTone } from "./markup";

export type { HighlightTone, TextSize, TextStep, TextTone };

/**
 * Inline text in a brand colour, a size and/or a highlight:
 * `Built with <Text tone="accent">Bun</Text>`, `<Text step={2}>larger</Text>`,
 * `<Text highlight="accent">today</Text>`.
 * Tones are the brand's (`text`, `muted`, `primary`, `accent`, `accent2`, their
 * `-soft` and `-deep` forms, `viz-0` to `viz-5`); a highlight is drawn behind the
 * words in the soft tint of `primary`, `accent` or `accent2`. A size is a `step`
 * from the size around the words (a whole number from -4 to 8, each step 1.125 times
 * the one below) or one of five fixed sizes (`size="lg"`); with both, the step goes
 * from the fixed size. What the dashboard's text editing writes for a colour, a size
 * or a highlight, so a hand edit never becomes inline styles. In MDX it needs no
 * import. Other props (`data-*`) go to the rendered span. A value outside these sets
 * is ignored.
 */
export function Text({ tone, size, step, highlight, children, ...rest }: { tone?: TextTone; size?: TextSize; step?: TextStep; highlight?: HighlightTone; children?: ReactNode; [data: `data-${string}`]: string | undefined }) {
  const t = toneOf(tone);
  const s = typeof size === "string" && Object.hasOwn(TEXT_SIZE_PX, size) ? size : null;
  const st = stepOf(step) || null;
  const hl = highlightOf(highlight);
  // A step alone scales the size around the words (an em is that size); with a fixed
  // size it scales that size. Either way to a whole canvas pixel.
  const fontSize = s ? `${st ? stepPx(TEXT_SIZE_PX[s], st) : TEXT_SIZE_PX[s]}px` : st ? `round(nearest, calc(1em * ${stepScale(st)}), 1px)` : undefined;
  return (
    <span
      data-text-tone={t ?? undefined}
      data-text-size={s ?? undefined}
      data-text-step={st ?? undefined}
      data-text-highlight={hl ?? undefined}
      style={{
        color: t ? TONE_VAR[t] : undefined,
        fontSize,
        lineHeight: s ? 1.2 : undefined,
        ...(hl ? { backgroundColor: highlightVar(hl), borderRadius: "0.2em", padding: "0 0.12em", boxDecorationBreak: "clone" as const, WebkitBoxDecorationBreak: "clone" as const } : {}),
      }}
      {...rest}
    >
      {children}
    </span>
  );
}
