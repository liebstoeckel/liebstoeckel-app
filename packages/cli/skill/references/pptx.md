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
- Carried as a **picture** with its source inside the file: a slide with its own components,
  Motion, animated code, a plugin, or MDX (`slides[].became: "picture"`,
  `carried[].reason`). `blur`/`zoom`/code transitions are `dropped` (the slide cuts in).
  Pictures and the backdrop need Chromium (`chromium_missing` otherwise; a deck of layouts
  and free layer slides needs none).
- Tell the user: which slides became pictures and why (they are not editable there), and
  the `fonts` the person opening the file must install (the file names fonts, it does not
  embed them).
- Picture and page flags (`--scale`, `--width`, `--quality`, `--raster`, `--page-size`,
  `--orientation`, `--margin`) are refused (exit 2).
- Keynote and Google Slides open the file but may drop the deck manifest and ids on saving:
  their saved file then imports only as a new deck (`deck_mismatch` into the old one).

## Take an edited export back into its deck

```bash
liebstoeckel import <file.pptx> --dir <deck> --dry --json   # show the user `plan` first
liebstoeckel import <file.pptx> --dir <deck> --json
```

`plan[]` has one `{ n, id, file, change }` per slide, `change` one of `add`, `change`,
`keep`, `remove`. Only pieces edited in the file change; untouched slide files stay byte for
byte. Show the user the `remove` entries before importing for real. A slide the deck drew
in code and the file edited comes back as its picture plus the edits
(`edited-carried-flattened`): tell the user, since their code for that slide is replaced.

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
