import type { ReactNode } from "react";

/** Brand colours text can take: the active brand's tokens, nothing else. */
export type TextTone = "text" | "muted" | "primary" | "accent" | "accent2";
/** A small fixed type scale, in canvas pixels (the slide is 1280x720). */
export type TextSize = "sm" | "md" | "lg" | "xl" | "2xl";

const SIZES: Record<TextSize, number> = { sm: 18, md: 24, lg: 32, xl: 44, "2xl": 60 };
const TONES: Record<TextTone, string> = {
  text: "var(--brand-text)",
  muted: "var(--brand-muted)",
  primary: "var(--brand-primary)",
  accent: "var(--brand-accent)",
  // A brand without a second accent shows the first.
  accent2: "var(--brand-accent2, var(--brand-accent))",
};

/**
 * Inline text in a brand colour and/or a size from a small fixed scale:
 * `Built with <Text tone="accent">Bun</Text>`. What the dashboard's text editing
 * writes for a colour or a size, so a hand edit never becomes inline styles. In
 * MDX it needs no import. Other props (`data-*`) go to the rendered span.
 */
export function Text({ tone, size, children, ...rest }: { tone?: TextTone; size?: TextSize; children?: ReactNode; [data: `data-${string}`]: string | undefined }) {
  const color = tone ? TONES[tone] : undefined;
  const fontSize = size ? `${SIZES[size]}px` : undefined;
  return (
    <span data-text-tone={tone} data-text-size={size} style={{ color, fontSize, lineHeight: size ? 1.2 : undefined }} {...rest}>
      {children}
    </span>
  );
}
