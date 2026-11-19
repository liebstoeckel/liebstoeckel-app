import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { animate, motion, useMotionValue } from "motion/react";

/** Shared entrance easing for the layout components (a soft settle). */
export const layoutEase = [0.22, 1, 0.36, 1] as const;

/** What a layout passes to an element of one of its parts: a hand edit's place
 *  and look (`style`, `hidden`) and an editor's markers (`data-*`). */
export type PartElementProps = { style?: CSSProperties; hidden?: boolean; [data: `data-${string}`]: string | undefined };

/** The kicker's text size, which a step on the kicker part goes from. */
export const KICKER_SIZE = "text-[13px]";

// The type of the layouts' texts (face, size, weight, spacing, colour) apart from where
// they sit: the part and a text box placed freely from it share the same classes, so a
// heading taken out of the layout looks as it did there.

/** A kicker's type. */
export const KICKER_LOOK = `font-mono ${KICKER_SIZE} uppercase tracking-[0.35em] text-accent`;
/** A heading's type at a size class. */
export const headingLook = (sizeClass: string) => `font-heading ${sizeClass} break-words font-semibold leading-[0.98] tracking-[-0.02em] text-text`;
/** A muted line under a heading (a subtitle, an insight) at a size class. */
export const ledeLook = (sizeClass: string) => `font-body ${sizeClass} leading-relaxed text-muted`;
/** A picture's caption. */
export const CAPTION_LOOK = "font-body text-lg text-muted";
/** A quotation's type at a size class. */
export const quoteLook = (sizeClass: string) => `font-heading ${sizeClass} break-words font-medium leading-[1.15] tracking-[-0.01em] text-text`;

/** Small mono overline with the brand accent, announces the slide topic. Its text
 *  sits in a span of its own, apart from the rule before it. */
export function Kicker({ children, text, ...rest }: { children: ReactNode; text?: PartElementProps } & PartElementProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: layoutEase }}
      className={`mb-5 flex items-center gap-3 ${KICKER_LOOK}`}
      {...rest}
    >
      <span className="h-px w-8 bg-accent" />
      <span {...text}>{children}</span>
    </motion.div>
  );
}

/** Pick a heading size class by text length so generated titles never overflow.
 *  `scale` shifts the whole ramp down for layouts with less room. */
export function headingSize(text: string, scale: "hero" | "large" | "medium" = "large"): string {
  const n = text.length;
  if (scale === "hero") {
    if (n <= 18) return "text-[112px]";
    if (n <= 34) return "text-[88px]";
    if (n <= 60) return "text-[68px]";
    return "text-[52px]";
  }
  if (scale === "large") {
    if (n <= 24) return "text-[72px]";
    if (n <= 48) return "text-[56px]";
    return "text-[44px]";
  }
  if (n <= 30) return "text-[52px]";
  if (n <= 60) return "text-[42px]";
  return "text-[34px]";
}

/** Slide heading in the brand display face, with the standard rise-in. */
export function SlideHeading({
  children,
  sizeClass = "text-[56px]",
  className = "",
  delay = 0.06,
  ...rest
}: {
  children: ReactNode;
  sizeClass?: string;
  className?: string;
  delay?: number;
} & PartElementProps) {
  return (
    <motion.h2
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: layoutEase, delay }}
      className={`${headingLook(sizeClass)} ${className}`}
      {...rest}
    >
      {children}
    </motion.h2>
  );
}

/** Muted supporting paragraph under a heading. */
export function Caption({ children, className = "", ...rest }: { children: ReactNode; className?: string } & PartElementProps) {
  return (
    <motion.p
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.6, delay: 0.2 }}
      className={`mt-6 max-w-xl break-words ${ledeLook("text-xl")} ${className}`}
      {...rest}
    >
      {children}
    </motion.p>
  );
}

/** Counts up to `value` on mount. Strings render as-is (for values like "24/7"). */
export function AnimatedNumber({
  value,
  prefix = "",
  suffix = "",
  decimals = 0,
}: {
  value: number | string;
  prefix?: string;
  suffix?: string;
  decimals?: number;
}) {
  const target = typeof value === "number" ? value : 0;
  const mv = useMotionValue(0);
  const [d, setD] = useState(0);
  useEffect(() => {
    if (typeof value !== "number") return;
    const c = animate(mv, target, { duration: 1.3, ease: layoutEase, onUpdate: (v) => setD(v) });
    return () => c.stop();
  }, [value, target, mv]);
  return (
    <span className="tabular-nums">
      {prefix}
      {typeof value === "number" ? d.toFixed(decimals) : value}
      {suffix}
    </span>
  );
}
