import type { ReactNode } from "react";
import { highlightOf, highlightVar, TEXT_SIZE_PX, TONE_VAR, toneOf, type HighlightTone, type TextSize, type TextTone } from "./markup";

export type { HighlightTone, TextSize, TextTone };

/**
 * Inline text in a brand colour, a size from a small fixed scale and/or a highlight:
 * `Built with <Text tone="accent">Bun</Text>`, `<Text highlight="accent">today</Text>`.
 * Tones are the brand's (`text`, `muted`, `primary`, `accent`, `accent2`, their
 * `-soft` and `-deep` forms, `viz-0` to `viz-5`); a highlight is drawn behind the
 * words in the soft tint of `primary`, `accent` or `accent2`. What the dashboard's
 * text editing writes for a colour, a size or a highlight, so a hand edit never
 * becomes inline styles. In MDX it needs no import. Other props (`data-*`) go to the
 * rendered span. A value outside these sets is ignored.
 */
export function Text({ tone, size, highlight, children, ...rest }: { tone?: TextTone; size?: TextSize; highlight?: HighlightTone; children?: ReactNode; [data: `data-${string}`]: string | undefined }) {
  const t = toneOf(tone);
  const s = typeof size === "string" && Object.hasOwn(TEXT_SIZE_PX, size) ? size : null;
  const hl = highlightOf(highlight);
  return (
    <span
      data-text-tone={t ?? undefined}
      data-text-size={s ?? undefined}
      data-text-highlight={hl ?? undefined}
      style={{
        color: t ? TONE_VAR[t] : undefined,
        fontSize: s ? `${TEXT_SIZE_PX[s]}px` : undefined,
        lineHeight: s ? 1.2 : undefined,
        ...(hl ? { backgroundColor: highlightVar(hl), borderRadius: "0.2em", padding: "0 0.12em", boxDecorationBreak: "clone" as const, WebkitBoxDecorationBreak: "clone" as const } : {}),
      }}
      {...rest}
    >
      {children}
    </span>
  );
}
