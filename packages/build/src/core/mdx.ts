// MDX to JS, configured exactly like the engine's Bun plugin (automatic React
// runtime, the MDX provider, Shiki with the brand's css-variables theme), so a
// slide compiles to the same code here, in the CLI and in the browser.
import { compile } from "@mdx-js/mdx";
import rehypeShiki from "@shikijs/rehype";
import { createCssVariablesTheme } from "shiki";
import { remarkImageImports } from "./mdx-images.ts";
import { rehypeEditStamps, type MdxTextSpan } from "./stamps.ts";

const codeTheme = createCssVariablesTheme({ name: "brand", variablePrefix: "--shiki-", fontStyle: true });

/** `stamps`: add edit stamps for the file at this deck-relative path (a dev server's
 *  or an editor's build only). They go in before Shiki, which leaves code alone. */
export async function compileMdx(source: string, stamps?: { file: string; collect?: (spans: MdxTextSpan[]) => void }): Promise<string> {
  const compiled = await compile(source, {
    jsxImportSource: "react",
    providerImportSource: "@mdx-js/react",
    development: false,
    // A relative markdown image imports its file, so the single file inlines it.
    remarkPlugins: [remarkImageImports],
    // `lazy` loads only the grammars a deck's code fences use. Without it Shiki
    // loads every bundled language on the first MDX file (about 6 s natively, and
    // megabytes of grammars in a browser). Unknown languages stay unhighlighted,
    // as before (onError swallows the failed load instead of failing the build).
    // No tokenize time limit, for the reason given in code.ts.
    rehypePlugins: [...(stamps ? [rehypeEditStamps({ source, file: stamps.file, ...(stamps.collect ? { collect: stamps.collect } : {}) })] : []), [rehypeShiki, { theme: codeTheme, langs: [], lazy: true, onError: () => {}, tokenizeTimeLimit: 0 }]],
  });
  return String(compiled);
}

/** The text nodes of an MDX file that a stamped build stamps, in document order, as the
 *  deck's build compiles it: where each sits in the source (UTF-16 offsets), whether the
 *  source is its text verbatim, and its text as it renders. Code is not among them. A
 *  tool that maps a stamped page's text back to the file reads the same compile. Throws
 *  when the file does not compile. */
export async function mdxTextSpans(source: string, file: string): Promise<MdxTextSpan[]> {
  let spans: MdxTextSpan[] = [];
  await compileMdx(source, { file, collect: (s) => (spans = s) });
  return spans;
}
