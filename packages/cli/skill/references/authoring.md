# Slide authoring conventions

A deck is a project (under `presentations/<name>/`) with:

- `index.html` — the page shell (a `<div id="root">` + the entry script). Rarely edited.
- `main.tsx` — the **entry**: renders `<Present>` with the ordered slide list.
- `slides/NN-name.tsx` (or `.mdx`) — one file per slide.
- `charts/` — scaffolded components (owned source from `liebstoeckel add`). Most
  registry items are charts and land here, but `add` writes each item to its manifest's
  `target` (see `references/components.md`), so other component types may land elsewhere.
- `package.json` — its `dev` and `build` scripts call `liebstoeckel dev` and
  `liebstoeckel build`. There is no `build.ts`, `server.ts` or `bunfig.toml` (decks from
  before 0.4 lose them on the next `liebstoeckel dev`; see
  `references/migrations/0003-scaffold-tooling-files.md`).
- `slides/*.code.md` — optional code files for animated code (below).

## A slide

A slide is a module with a **default-exported React component**, optionally a
**`notes`** export (presenter notes). The component renders onto a fixed
**1280×720** canvas that is scaled to fit (author at that size; don't set your own
viewport units for layout).

```tsx
// slides/02-growth.tsx
import { BarChart } from "../charts/BarChart";

export const notes = (
  <div><p>Revenue tripled; call out Q4.</p></div>
);

export default function Growth() {
  return (
    <div className="flex h-full w-full flex-col justify-center px-24">
      <h2 className="font-heading text-5xl text-text">Revenue grew 3×</h2>
      <BarChart data={[{ label: "Q1", value: 128 }, { label: "Q4", value: 384 }]} />
    </div>
  );
}
```

Use Tailwind classes and the brand tokens (`text-text`, `bg-surface`, `text-accent`,
`border-border`, `font-heading`, `font-mono`). Charts already read the brand palette.

## Wiring a slide into the deck (required)

A new slide file does nothing until it's listed in `main.tsx`. Add an import and put
it in the `slides` array **in display order**. To include a slide's `notes`,
`transition` or `backdropProps`, import it as a namespace; a default import passes
only the component and silently drops those exports. A default import is fine only
for a slide that exports nothing else:

```tsx
// main.tsx
import * as intro from "./slides/01-intro";
import * as growth from "./slides/02-growth";   // namespace → carries `notes`

// Keep the scaffolded hot-module pattern intact (hot.data root + accept()):
// it lets dev-mode slide edits apply without resetting the deck to slide 1.
const root = (import.meta.hot.data.root ??= createRoot(document.getElementById("root")!));
root.render(
  <StrictMode>
    <Present title="Q4 Review" brands={["nocturne"]} slides={[intro, growth]} />
  </StrictMode>,
);
import.meta.hot.accept();
```

A slide written in the list as `{ slide: backup, skip: true }` is **skipped
when presenting**: it stays in the deck (overview, thumbnails, PDF) but next
and previous step over it. People set and clear it from the dashboard's slide
list; keep the wrapper as it is unless asked to show the slide again, and keep
slides in `slides={[...]}` as plain identifiers (or that wrapper) so the
dashboard can reorder, duplicate, skip and delete them by hand.

## Steps (progressive reveal)

Wrap content in `<Step>` (from `@liebstoeckel/engine`) to reveal it across key
presses:

```tsx
import { Step } from "@liebstoeckel/engine";
// …
<Step>▹ First point</Step>
<Step>▹ Second point</Step>
```

## Brands

`<Present brands={["nocturne"]} />` selects the active brand; `liebstoeckel new
--brand <brand>` sets the default. Re-theming a deck = change the brand; every
component and token follows. Don't hard-code hex colors — use tokens / `useBrandColors`.

To **create a custom brand** (typed `defineTheme` in `brands/<name>.ts` wired via
`brandThemes`) and bundle its fonts, see `references/brands.md`.

## Backdrop

`<Present backdrop={Sky} />` sets the decoration behind every slide (omit it for
the default atmosphere, `null` for a flat background). A backdrop component gets
`still` (thumbnails, overview, print, capture, presenter previews: render a
motionless frame), `slide` (0-based index of the slide it is drawn behind) and its
own props, which a slide sets with `export const backdropProps = { palette: "dusk" }`.
Type it as `BackdropComponent<SkyProps>` from `@liebstoeckel/engine`, every own
prop optional, and annotate the slide's export (`export const backdropProps: SkyProps`),
since nothing else checks it. The slide must be imported as a namespace
(`import * as dusk from "./slides/05-dusk"`) or the export is dropped. Use `backdropProps` for anything tied to a slide (a palette, a
scene): it moves with the slide when the deck is reordered. Use `slide` only for
progress. Animate only `transform` and `opacity` (CSS keyframes or transitions).
Full example: the authoring guide in the docs, "The deck's backdrop".

## MDX slides

A slide can be `.mdx` instead of `.tsx` for prose-heavy content; it still
default-exports its content and may `export const notes`. Import components at the top
of the MDX as usual.

`<Text tone size>` (no import needed in MDX) colours or sizes a few words inline: `tone` is a
brand colour (`text`, `muted`, `primary`, `accent`, `accent2`), `size` a fixed scale in canvas
pixels (`sm` 18, `md` 24, `lg` 32, `xl` 44, `2xl` 60). It is what editing text by hand writes
(with `**bold**`, `*italic*`, `~~strike~~` and links), so expect it in edited slides and keep it.

`<Box x y w h>` (no import needed in MDX; from TSX `import { Box } from "@liebstoeckel/components"`)
is what dragging and resizing a part by hand writes, on lines of its own with blank lines inside so
the Markdown in it still parses. `x` and `y` are offsets in canvas pixels from the place the
slide's layout gives the part (a CSS translate, nothing else moves), not positions on the slide;
`w` and `h` set its size. Keep a Box and its numbers when you change the slide around it, unless
you are asked to move or resize that part; removing the Box puts the part back where the layout
has it. A resized chart has its own `width` and `height` changed instead of a Box size.

`<Image src alt width height fit focus rounded>` (no import needed in MDX; from TSX
`import { Image } from "@liebstoeckel/components"`) shows a picture imported from `assets/`, and a
Markdown image with a relative path (`![Loaves](../assets/loaves.webp)`) is imported for you.
Add the user's pictures with `liebstoeckel image add`: see `images.md`.

## Layout slides formatted by hand

The layouts' text props take the same marks as a small inline markup: `**bold**`, `*italic*`,
`~~strike~~`, `[text](https://...)` and `[text]{tone=accent step=2}` (a backslash keeps a marker
character as it is: `\*` in a JSX attribute string, `"\\*"` in a JavaScript string). A `step` is a
size in steps from the text's own size, a whole number from -4 to 8, each 1.125 times the one below
(what the editors write for a size; older decks also have `size=lg`). Each layout also takes `parts`,
per-part overrides keyed by the part names it documents (`title`, `kicker`, `bullets.2`,
`stat.1.label`, `left.bullets.0`, ...): `x`/`y` (an offset, as `Box`), `w`/`h`, `tone`, `step`,
`size`, `align`, `bold`, `italic`, `hidden`:

```tsx
<BulletsSlide title="**Eighteen** owners shared how they work" bullets={bullets}
  parts={{ title: { x: 40, y: -16 }, "bullets.1": { tone: "accent" } }} />
```

Both are what editing a layout slide by hand writes. Keep the marks on the words that remain when
you rewrite a text, keep `parts`, and renumber `bullets.N` / `left.bullets.N` / `stat.N` keys
(0-based) when you add, remove, reorder or move items (also between a two-column slide's columns)
so each entry stays with its item. The part names per layout are in the
components reference ("Parts").

Each layout also takes `layer`, a list of items placed freely on the 1280x720 canvas, in front of
its content: `{ id, kind: "text" | "image" | "shape", x, y, w, h?, ... }` (text with the marks
above and a `tone`; an image's `src` from an import plus `alt`; a shape `rect`, `ellipse`, `line`
or `arrow` in brand tones, a line running from `(x, y)` to `(x + w, y + h)`). An MDX slide writes
it as one `<Layer items={[...]} />` at its top level, no import. Use it only for a callout, a logo,
a box around a number or an arrow, never in place of a layout. Keep a slide's `layer` when you
rewrite the slide (its items do not move with the text, so check they still sit where they make
sense), give a new item a short lowercase `id` unique on the slide (`t1`, `logo`), and see the
components reference ("Free layer") for every field. An item whose `id` is a part's name
(`title`) while `parts` hides that part is the part placed freely by hand: change its words in
both the item's `text` and the prop, and keep the item and the hiding.

## Animated code (code files)

Fenced code blocks in MDX are highlighted at build time. For code that changes
step by step, write the states into a **code file**, `slides/<name>.code.md`, one
fenced block per state (the fence's language highlights it; text outside the
fences is ignored), and pass its import to `<CodeMagic>`:

````md
```ts
function greet(name) {}
```

```ts
function greet(name: string) {}
```
````

```tsx
import { CodeMagic } from "@liebstoeckel/engine";
import greet from "./greet.code.md";

export default function CodeSlide() {
  return <CodeMagic title="greet.ts" steps={greet} />;
}
```

Each state after the first takes one step (one press). Do not write new
`codeStory` macro calls: they still build but are deprecated; when you touch a
slide that uses one, suggest moving its states into a code file. No other macro builds.
