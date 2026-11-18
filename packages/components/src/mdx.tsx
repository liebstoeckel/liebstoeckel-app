import type { ReactNode } from "react";
import { Box } from "./box";
import { Image } from "./image";
import { Layer } from "./layer";
import { Text } from "./text";

// Maps MDX/Markdown elements → themed components. Authors write plain Markdown;
// the look comes from these classes resolved against the active brand tokens.
export const mdxComponents = {
  h1: (p: { children?: ReactNode }) => (
    <h1 className="font-heading text-7xl font-bold tracking-tight text-text" {...p} />
  ),
  h2: (p: { children?: ReactNode }) => (
    <h2 className="font-heading text-4xl font-semibold text-primary" {...p} />
  ),
  p: (p: { children?: ReactNode }) => (
    <p className="font-body text-2xl leading-relaxed text-muted" {...p} />
  ),
  ul: (p: { children?: ReactNode }) => (
    <ul className="mt-4 space-y-3 font-body text-2xl text-text" {...p} />
  ),
  // Other props (an editor's source stamps) go to the span that holds the text.
  li: ({ children, ...rest }: { children?: ReactNode }) => (
    <li className="flex gap-3">
      <span className="text-accent">▹</span>
      <span {...rest}>{children}</span>
    </li>
  ),
  // Bold is in the accent colour, unless its words have a colour of their own (a
  // <Text tone> around them: the theme's stylesheet lets that colour through).
  strong: (p: { children?: ReactNode }) => <strong className="font-semibold text-accent" {...p} />,
  // A link is in the accent colour and underlined, so it differs from underlined words.
  a: (p: { children?: ReactNode; href?: string }) => <a className="text-accent underline decoration-accent underline-offset-4" {...p} />,
  // Inline code gets a themed pill; block code (Shiki-highlighted, children are
  // colored <span>s, not a string) passes through so the parent .shiki <pre> styles it.
  code: (p: { children?: ReactNode; className?: string }) =>
    typeof p.children === "string" ? (
      <code {...p} className="rounded bg-surface px-2 py-0.5 font-mono text-accent" />
    ) : (
      <code {...p} />
    ),
  // A markdown image fits the slide: never wider than its column, never taller than
  // two thirds of the 720px stage (a photo is often several times the slide's size).
  img: (p: { src?: string; alt?: string }) => <img className="max-h-[480px] max-w-full" {...p} />,
  // Available in every MDX slide without an import.
  Text,
  Box,
  Image,
  Layer,
};
