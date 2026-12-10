# PowerPoint files (.pptx): export, import, tidy up

Two commands, both offline: `liebstoeckel export --format pptx` (a deck as an editable
file) and `liebstoeckel import <file.pptx>` (a file as a new deck, or an edited export back
into its deck). Always pass `--json` and read the report; a carried part is not a failure
(`ok: true`, exit 0). Public guide: https://docs.liebstoeckel.app/guides/powerpoint/

## Export for someone on PowerPoint

```bash
liebstoeckel export --dir <deck> -o <deck-name>.pptx --json
```

- From the deck **folder**, never a built `.html` (`pptx_needs_source`).
- Native in the file: the brand as the theme, the type scale as the master's text styles,
  the backdrop on the slide master, one slide layout per layout (placeholders named after
  the parts), sections from `SectionSlide`s, skipped slides as hidden slides, free layer
  items (text, pictures, shapes, tables), the registry's bar/line/area/donut charts and
  sparklines as native charts, notes, `reveal` steps as on-click builds, `fade`/`slide`/`none`
  transitions.
- **Drawn** (`became: "drawn"`): a slide with its own components, Motion, or MDX leaves
  as what the browser draws, its source kept inside the file. Words become text boxes,
  boxes and simple SVG drawings shapes, the first `h1` (else `h2`, in the slide's upper
  half) the title placeholder, colours near a brand tone that tone. Pictures of single
  elements: every chart (`chart`), what the format cannot hold or a kind known to draw
  differently elsewhere (`rule:<kind>`, e.g. `rule:filter`, `rule:transform`,
  `rule:replaced-img`), and what the export's own check found drawn differently
  (`self-check`). They are in `walk.pictures[]` (`{ item, reason, detail }`), not in
  `carried`.
- **One picture of the whole slide** (`became: "picture"`): a slide with a plugin or
  animated code (`carried[].reason` `plugin`, `animated-code`), and a drawn slide the
  export's check could not bring close to the deck (`walk-floor`). `--slide-pictures`
  makes every slide drawn by its own code one picture, as before (layout and free layer
  slides stay native); PNG and PDF refuse that flag.
- `blur`/`zoom`/code transitions are `dropped` (the slide cuts in). Drawn slides,
  pictures and the backdrop need Chromium (`chromium_missing` otherwise; a deck of
  layouts and free layer slides needs none).
- Picture and page flags (`--scale`, `--width`, `--quality`, `--raster`, `--page-size`,
  `--orientation`, `--margin`) are refused (exit 2).

### Reading the export report

Per slide in `slides[]`:

| field | read it as |
|---|---|
| `became` | `layout:<name>`, `section`, `free`: native. `drawn`: text and shapes plus pictures. `picture`: one picture |
| `walk.share` | `words`, `shapes`, `area`: fractions 0..1 of the slide that are native (words in text boxes, shapes, area no picture covers; chart words not counted) |
| `walk.pictures[]` | `{ item, reason, detail }`: `chart`, `rule:<kind>`, `self-check` |
| `walk.colors` | `theme` (colours written as brand tones), `literal` (`#RRGGBB` kept as they are: the slide's own choice, not a fault) |
| `outline.title` | `placeholder` (title placeholder, `outline.item`), `no-title` (no `h1`/`h2` in the upper half: no title in PowerPoint's outline), `title-pictured` (inside a picture; its alt text holds the words) |
| `carried[]` | `{ part, reason, detail }`; `walk-floor` = a drawn slide that fell back to one picture |

`counts` is `{ native, free, drawn, carried }`.

Tell the user: per drawn slide only what is not plain (pictures other than charts, with
their reason, and `walk.share.words` below 1), every slide that became one picture and
why, `no-title` slides when they will use the outline or a screen reader, and the `fonts`
the person opening the file must install (the file names fonts, it does not embed them).
To fix a picture on a drawn slide, change the slide: a `rule:transform` on a turned
heading, a `rule:filter` on a blurred box, a `rule:text-shadow` go native without that
effect. Ask the user before trading a look for editability. `no-title`: give the title
a real `<h1>` (or `data-lst-part="title"`) in the upper half of the slide.

### Slides whose words edit back

Only words written as plain text in the slide's own file come back from an edited file:

```tsx
<h1>Revenue doubled</h1>                       // JSX text: comes back
<Stat label="Customers" value="1,240" />        // a string prop: comes back
<h1>{`Revenue ${growth}`}</h1>                  // computed: reported, not patched
<h1>{data.title}</h1>                           // from data: reported
<h1>{title.toUpperCase()}</h1>                  // reshaped: reported
```

When a slide's words are meant to be edited in PowerPoint, write them as literals in the
slide file (a string or template without `${...}`, JSX text), not built from data or passed
through props from another file, and do not show the same literal twice. In MDX, the
Markdown's text comes back (paragraphs, headings, list items, words inside a mark); words
drawn by a component inside the MDX do not.
- Keynote and Google Slides open the file but may drop the deck manifest and ids on saving:
  their saved file then imports only as a new deck (`deck_mismatch` into the old one).

## Take an edited export back into its deck

```bash
liebstoeckel import <file.pptx> --dir <deck> --dry --json   # show the user `plan` first
liebstoeckel import <file.pptx> --dir <deck> --json
```

`plan[]` has one `{ n, id, file, change }` per slide, `change` one of `add`, `change`,
`keep`, `remove`. Only pieces edited in the file change; untouched slide files stay byte for
byte. Show the user the `remove` entries before importing for real. A slide that left as
one picture and was edited in the file comes back as its picture (where it was moved to)
plus the edits (`edited-carried-flattened`): tell the user, since their code for that slide
is replaced.

A **drawn** slide keeps its code. `findings[]` lists each edit on one:
`{ slide, item, kind, check?, source?: { file, line }, next }`.

| kind | what to do |
|---|---|
| `text-patched` | the new words are in the code at `source`; check the slide (`build --check`, dev mode) |
| `text-reverted` | not taken, `check` says why: `patch_unverified` (no Chromium: `liebstoeckel doctor --install-chromium`, import again), `build`, `show`, `read-back`, `characters`, `same-literal`, `empty`, `source-changed`, `structure` (a new list item or paragraph in MDX). Make the edit by hand at `source` if the user wants it |
| `text-computed` | the code computes the words: change the data or expression the user means, at `source` when given |
| `text-across-literals` | the edit spans several pieces of text or crosses a Markdown mark: make it by hand |
| `moved`, `recolored`, `added`, `removed` | the slide's code decides places, looks and items: change the code if the user wants it |

Do these by hand in the slide's file, then `build --check`. A file exported before drawn
slides existed (such slides one picture each) imports as it always did.

Refusals change nothing:

| code | what to do |
|---|---|
| `deck_mismatch` | the file is from another deck or none: import it as a new deck |
| `conflict` | both sides changed the pieces in `conflicts[]` (`{ slide, piece }`): ask the user which side to keep; to keep the file's, undo the deck's change to those pieces; to keep the deck's, the user undoes the edit in the file; then import again |
| `exists` | a new deck's folder exists: pick another `--name` |
| `unsupported_format` | `.ppt`, `.pptm`, Keynote, OpenDocument: ask the user to save as `.pptx` |
| `encrypted` | ask for a copy without a password |
| `invalid_pptx` | damaged or not a presentation |
| `unsupported_deck` | the deck's slide list is built in code; slides cannot be placed in it |
| `unknown_brand` | `--brand` names no bundled brand |
| `pptx_trace_mismatch` | a drawn slide's stored source or trace does not match the deck (`slide`, `reason`: `source-hash`, `path`, `literals`, `literal-index`): export again and redo the edits in the new file |

## Import a file as a new deck

```bash
liebstoeckel import <file.pptx> --dir ./presentations --json          # ./presentations/<file-name>
liebstoeckel import <file.pptx> --name spring-talk --brand nearest --json
```

The new deck has one slide file per slide (`slides/NN-<title>.tsx`), pictures in `assets/`,
the registry's charts in `charts/`, the theme as a brand proposal `brands/<name>.ts` (or
`--brand <bundled>` / `--brand nearest`), the masters' graphics as
`components/backdrop.tsx`, and fallback fonts in `fonts.css`. Elements the deck cannot
express keep their XML in `.liebstoeckel/pptx/<slide-id>/` and stand in on the slide as a
picture (a marked box, `no-renderer`, without `deckcraft-cli` on the PATH or
`LIEBSTOECKEL_DECKCRAFT`). The next export writes the original back while its stand-in is
unchanged.

## Tidy up after an import

Work from the report (`--json`), slide by slide, then validate. Ask the user first whether
the file's look must stay exact or the deck may follow its own layouts: tidying changes
positions and sizes.

1. **`became: "free"`** (a slide without a title placeholder, all free layer items). Open
   the slide file. If its items are really a title plus points, a title plus a picture, a
   section header or a title slide, rewrite it on the matching layout (`BulletsSlide`,
   `ImageSlide`, `SectionSlide`, `TitleSlide`, ...; exact props from
   `references/components.md`), moving the words into the layout's props. Leave a slide
   that is a real arrangement (a diagram of shapes, a picture collage) as free items.
2. **Keep carried stand-ins.** An item whose `id` has files in
   `.liebstoeckel/pptx/<slide-id>/layer.<id>.*` and is listed in `carried[]` stands in for
   an element the deck cannot draw. When rebuilding a slide, put that item on the new
   layout's `layer` with the same `id`, `x`, `y`, `w`, `h` and `src`; changing or dropping it
   loses the original element on the next export. Keep the slide's file name too: its id is
   the folder name under `.liebstoeckel/pptx/`.
3. **Layout slides with `parts` overrides** that only reproduce the foreign file's
   placement (odd `x`/`y`, a negative `y`, a `step` or `tone` on the title) can be removed
   when the user wants the deck's own look; keep them when the look must stay.
4. **Warnings.** `simplified`: a colour, size or stroke moved to the nearest brand tone or
   step; fix the brand proposal in `brands/<name>.ts` if colours are off, rather than
   per slide. `font-missing`: the file's font stays named first with an open fallback of
   the same widths bundled; nothing to do unless the user wants another font.
   `dropped`: animations or a transition the deck does not show; kept for the next export.
   `no-renderer`: ask the user to install DeckCraft's `deckcraft-cli` and import again as
   a new deck to get real pictures instead of marked boxes.
5. **Validate:** `liebstoeckel build --check --dir <deck> --json` until `ok: true`, then
   `build --check --visual` for clipped text (imported text boxes are sized for the
   original font).

Edit mode in dev mode shows tables locked and leaves block arrows, braces, words in a shape
and turned items to code: change those in the slide file.
