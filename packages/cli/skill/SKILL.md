---
name: liebstoeckel-deck
description: >-
  Create and edit liebstoeckel presentation decks from source material (reports,
  notes, data). Scaffolds a deck, adds visx chart components from the registry,
  wires in real data, validates, and builds to a single self-contained HTML or
  exports PNG/PDF/PPTX; imports a .pptx as a deck, or an edited export back into its
  deck. Also runs dev mode: serve a deck with hot reload and apply the
  user's in-browser slide annotations live. Use when the user asks to turn a
  document into slides, build or edit a presentation/deck, add a chart to a slide,
  turn a PowerPoint file into a deck or a deck into one, asks for dev mode or to pick up / apply their annotations, wants to work on a
  cloud deck in a local folder (liebstoeckel attach, "Work locally"), or mentions
  liebstoeckel.
metadata:
  version: 0.0.0
license: MPL-2.0
---

# General

- **Environment** — liebstoeckel is a framework written in Bun, and the `liebstoeckel` CLI
  brings its own pinned Bun: the machine needs no Bun (Node with npm is enough), and a
  `bun` on PATH is never used for it. Drive everything through the `liebstoeckel` CLI via
  bash. Install or add a deck's npm packages with `liebstoeckel install [package...]`
  (`--dev` for devDependencies), never `bun install`/`bun add`/`npm install` by hand.
  If the CLI says its Bun runtime is not installed (`code` `bun_missing`,
  `bun_variant_missing`, `bun_version_mismatch`, ...), show the user its `fix` line:
  it is an install problem, not a deck problem.
- **Staying current** — `liebstoeckel doctor --json` reports
  `cli: { version, latestKnown, updateAvailable }`. When `updateAvailable` is true,
  tell the user and suggest running `liebstoeckel update` (it updates the deck's
  `@liebstoeckel/*` packages and/or a global CLI install, then refreshes this skill).
  Don't run it unprompted — it changes the deck's dependencies. A stale copy of this
  skill needs no action: the CLI refreshes it automatically. Exception: when `doctor`
  reports `skill.held: true` (`code: "engine_behind_skill"`), the deck runs an older
  engine than this skill describes, so features named here (e.g. `<JoinCard />`) may not
  build. Tell the user and suggest `liebstoeckel update`; until then, check an export
  exists in `node_modules/@liebstoeckel/engine` before using it.
- **Bun plugins** — `liebstoeckel doctor --json` (in the deck, or with `--dir`)
  also reports `pluginProblems: [{ plugin, message }]`: Bun plugins the deck's
  `bunfig.toml` lists under `[serve.static]`, which liebstoeckel no longer runs (it
  builds with its own core; the three the old scaffold wrote are ignored). Tell the user
  and, with their go, remove the entry; if the deck relied on what the plugin did, that
  has to move into the deck's source.
- **Scaffold migrations** — `liebstoeckel doctor --json` (run in the deck, or with
  `--dir <deck>`) also reports `migrations: [...]`. For an entry with `needed: true`,
  read the skill file named by its `reference` (e.g.
  `references/migrations/0001-hmr-entry-boundary.md`) and apply the change it
  describes; entries with `autoPatchable: true` are applied automatically by
  `liebstoeckel dev`, so prefer just running dev mode when that is where you are
  headed anyway. If the deck diverges from a convention deliberately, record an
  opt-out with a reason under `liebstoeckel.migrationOptOut` in the deck's
  `package.json` (the guide shows the shape) instead of leaving the hint to repeat.
- **Structure**
  - A deck is authored as an **npm package** (its own `package.json`) of MDX/TSX slide
    files.
  - A deck compiles to **one self-contained `.html`** — JS, CSS, fonts, and assets all
    inlined; no server, CDN, or runtime deps.
  - That same `.html` **renders standalone** (open it directly, offline — plugins show a
    fallback), or can be **hosted live** with
    `liebstoeckel live [deck|dir|--dir <deck>] [opts]`, which enables the Yjs plugins
    (poll, Q&A, reactions) for a full presenter/audience session.

# Authoring liebstoeckel decks

liebstoeckel is a code-first presentation framework: a deck is a project of
**MDX/TSX slide files** that builds to **one self-contained `.html`**. You author it
by writing slides and scaffolding chart components from a registry — the same code a
human writes. The `liebstoeckel` CLI does the scaffolding, building, and validating;
you write content and wire data. Drive everything through the CLI via bash.

**Always prefer the CLI's `--json` output** (it's the machine contract) and **run
`liebstoeckel build --check` in a loop until it passes** before declaring done — that
is your correctness signal. In JSON mode (on by default when you pipe the output)
stdout is exactly one JSON document, failures included: a failure is
`{ "ok": false, "error", "code", "hint"? }`, so branch on `code` and follow `hint`.
Exit code 2 means you passed an option or argument the command does not take (the
hint names the closest one; never guess flags).

## Create a deck from a source document

1. **See what charts exist** (do this first — never guess component names or data shapes):
   ```bash
   liebstoeckel registry list --json
   ```
   This returns every component with its `name`, `type`, and `dataShape`.

2. **Scaffold the deck:**
   ```bash
   liebstoeckel new <name> --dir presentations [--brand <brand>]   # creates ./presentations/<name>
   # without --dir, `new` creates ./<name> in the current directory
   ```

3. **Outline the slides** from the source: a title, then one slide per key point.
   Decide which points are best shown as a chart and what data each needs.

4. **For every chart slide**, inspect the exact contract, scaffold it, then use it:
   ```bash
   liebstoeckel registry view bar-chart --json    # exports, props, dataShape, example
   liebstoeckel add bar-chart --dir ./presentations/<name>
   ```
   Then write a slide that imports the component (from where `add` wrote it) and passes
   data **matching its `dataShape`** — see `references/components.md`.

   The scaffolded `.tsx` is now **owned source in the deck** — it belongs to the deck,
   not to a package. Passing data via props is the common path, but when the slide needs
   something the props don't expose (a different palette, an extra series, an annotation,
   dropping the legend, a layout or motion tweak), **edit `charts/<Name>.tsx` directly to
   fit the use case.** That is the whole point of scaffolding owned source; don't work
   around a chart's limits when you can change the chart.

5. **Write prose slides** as MDX/TSX following `references/authoring.md`. For a
   picture the user gave you (a photo, a logo, a screenshot), run
   `liebstoeckel image add <file> --name <name> --dir <deck> --json`, then use the
   `import` line and the `<Image>` element it prints, with real alt text: see
   `references/images.md`.

6. **Validate and fix in a loop:**
   ```bash
   liebstoeckel build --check --dir ./presentations/<name>   # JSON: { ok, diagnostics[] }
   ```
   If `ok` is false, fix each diagnostic (it carries `file`/`line`/`message`) and
   re-run until `ok` is true.

   Once it compiles, add `--visual` for a headless render pass that lints every
   slide for cut-off text and overflowing containers (needs Chromium; skips
   cleanly without one):
   ```bash
   liebstoeckel build --check --visual --dir ./presentations/<name>   # + visual: { count, findings[] }
   ```
   Each finding carries `slide` (0-based), the clipped `text`, and a `detail`
   like "text sticks 39px past the svg's left edge". Fix by shortening the
   content or giving the layout more room (e.g. a wider chart margin), then
   re-run until `findings` is empty.

7. **Build or export:**
   ```bash
   liebstoeckel build ./presentations/<name>                 # → dist/<name>.html
   liebstoeckel export ./presentations/<name> --format pdf -o deck.pdf
   liebstoeckel export ./presentations/<name> --page-size a4 -o handout.pdf   # printable: slide fitted on A4
   liebstoeckel export --dir ./presentations/<name> -o deck.pptx --json        # editable PPTX
   ```
   Report the output path.

   A **PPTX** is made from the deck folder (never a built `.html`: that fails with
   `pptx_needs_source`). Layout slides, free layer items, the registry's charts, notes,
   sections and skipped (hidden) slides stay editable. A slide drawn by its own code (own
   components, Motion, MDX) leaves as what the browser draws (`became: "drawn"`): words as
   text boxes, boxes as shapes, every chart and what the format cannot hold as a picture
   of that element alone (`slides[].walk.pictures[].reason`), its source kept in the file.
   Plugins and animated code stay one picture of the slide. Pictures are not errors
   (`ok: true`): tell the user how much of each drawn slide is native
   (`walk.share.words`), which pictures are not charts and why, any slide that became one
   picture (`carried[].reason`, `walk-floor`), and the `fonts` the person opening the file
   must install. `--slide-pictures` makes every such slide one picture, as before. Words
   edited in the file come back into the code only where they are plain text in the
   slide's file (a string or JSX text, not computed): see `references/pptx.md`.
   Picture and page flags (`--scale`, `--width`, `--quality`, `--raster`, `--page-size`,
   `--orientation`, `--margin`) are refused for PPTX (exit 2). Exporting for someone on
   PowerPoint, and what Keynote and Google Slides drop: `references/pptx.md`.

## Import a .pptx

To start from a presentation file, or to take back a file the user edited after a PPTX
export:

```bash
liebstoeckel import talk.pptx --dir ./presentations --json        # new deck ./presentations/talk
liebstoeckel import deck.pptx --dir ./presentations/<name> --dry --json   # what would change
liebstoeckel import deck.pptx --dir ./presentations/<name> --json  # back into its deck
```

A new deck gets one slide file per slide on the deck's layouts (or free layer slides),
its pictures in `assets/`, the registry's charts, and the file's theme as a brand
proposal in `brands/<name>.ts` (`--brand <bundled>` or `--brand nearest` instead).
Elements the deck cannot express are kept under `.liebstoeckel/pptx/` and stand in as a
picture (or a marked box, `no-renderer`, without DeckCraft's `deckcraft-cli` on the PATH);
the next PPTX export puts them back while the stand-in is untouched. Into its own deck,
only what changed in the file since the export changes; preview with `--dry` and show
the user `plan` (slides `add`, `change`, `remove`) before importing for real. On slides
drawn by their own code, `findings[]` says what became of each edit (`text-patched` went
into the code; anything else is for you to do by hand at `source`, following `next`).
Refusals
change nothing: `deck_mismatch` (another deck's file: import as a new deck), `exists`
(pick another `--name`), `conflict` (both sides changed `conflicts[]`: ask the user which
side to keep), `unsupported_format` (ask for a `.pptx`), `encrypted`, `invalid_pptx`,
`pptx_trace_mismatch` (the file no longer matches the deck's code: export again).
Report `simplified` and `font-missing` warnings to the user, then run `build --check`.

A **new** deck from someone else's file is worth a tidy-up pass from the `--json` report:
slides that `became: "free"` rebuilt on a layout where they are really a title and points,
carried stand-ins kept on the slide with their `id` and place (or the original element is
lost on the next export), `parts` overrides that only copy the foreign placement dropped if
the user wants the deck's look. The recipe: `references/pptx.md`.

## Edit an existing deck

Decks live under `presentations/<name>/` (or the project root). Slides are the files
in `slides/`, listed in order by the entry. To add/replace a slide, swap a chart, or
re-theme, see `references/editing.md`. Always finish with the `build --check` loop.

Only have a built `.html`? Recover the editable project first with
`liebstoeckel eject <deck.html> [outdir]`, then edit and rebuild as usual (details and
the rebuild's trust caveat in `references/editing.md`).

Building a deck runs its code on this machine, so a deck you did **not** scaffold here
is untrusted and `build`/`build --check` on it fails with an `untrusted deck` error.
**Never** pass `--trust` (or set `LIEBSTOECKEL_TRUST_BUILD=1`) on your own — relay the
trust question to the user and only proceed once they explicitly confirm. See the trust
note in `references/editing.md`.

## Edit live from the browser (dev mode)

When the user wants to iterate on a running deck — "start dev mode", "watch my
annotations", "apply what I marked up" — serve it with `liebstoeckel dev` (hot
reload plus the dev shell with the annotation sidebar) and enter the poll loop:
`liebstoeckel dev poll` blocks until the user sends an annotation batch, prints it
as JSON, and exits. Apply the annotations to the slide source (hot reload shows the
edit; do **not** run `build`), reply with `dev poll --reply <batchId> done --data
'<json>'`, and poll again. Every event carries an `_instructions` field: follow it —
it is the authoritative next step. Deck warnings (`deck_log`), build problems
(`build_status`) and Bun-plugin entries (`plugin_status`) arrive on the same poll and take no reply. Full contract, harness policy, and the reply
shape: `references/dev-mode.md`.

## Work on a cloud deck locally (attach)

When the user wants a deck from their liebstoeckel workspace in a folder here (they pasted
`liebstoeckel attach <deck>`, a workspace link `https://<app>/decks/<id>/edit`, or the
"Work locally" prompt), run:

```bash
liebstoeckel attach <deck id or link> --json
```

It continues in a folder that already has the deck, or clones it, then keeps running as
`dev --live` (the folder and the cloud deck stay in step): run it in the background and
read its first two stdout lines, attach's result (`{ ok, deck, dir, action, ... }`) and
dev's startup line (`{ ok, url, port }`). Then tell the user the folder and the preview URL.

- **`code: "attach_question"` (exit 2)**: attach will not guess where the deck goes. Show
  the user `error` (the question) and each choice's `label`, let them pick, then run attach
  again with the chosen choice's `args` (replace `<path>` with the folder they name).
  Nothing was written yet. Never pick a choice yourself.
- **`not_logged_in`**: the user signs in, not you. Show them the hint's command
  (`liebstoeckel login --api <server>`) to run in their terminal, wait, then attach again.
  **`server_mismatch`**: they are signed in to another server; same fix with the hint's
  `--api`.
- **`not_found`**: none of the user's workspaces holds the deck (the CLI looks in all of
  them); check the deck id with the user.
- Attaching runs the deck's code (dev builds it): attach decks the user asked for.
- In the deck's workspace you show as "<user>'s <agent>" (e.g. "Dana's Claude Code"), on
  the slides whose files you change. If your harness sets no agent marker, pass
  `--as "<your name>"` to attach or `dev --live`; `liebstoeckel doctor` shows what it sees.

The deck id lives in the folder's `package.json` (`"liebstoeckel": { "deck": "<id>",
"server": "<api>" }`); `pull`, `push --source` and `dev --live` find the deck from it.
Never edit or remove it unless the user asks. Details, the other codes and view-only
access: `references/cloud.md`.

## Brand a deck (custom theme / fonts)

Pick a built-in brand with `liebstoeckel new <name> --brand <liebstoeckel|nocturne|acme|sunset>`,
or create a **custom** one. A brand is a typed token object (colors, fonts, chart
palette); define it with `defineTheme` in `brands/<name>.ts` and wire it via
`<Present brands={["<name>"]} brandThemes={[brand]}>` + `<body data-brand="<name>">`.
**Don't hand-write a raw `[data-brand]` CSS block, and don't hardcode hex in slides**
— use role tokens (`text-primary`, `bg-surface`, `font-heading`).

Fonts are the one real trap: a brand names a font, but glyphs only ship if a matching
`@font-face` is **bundled**. Naming a `"… Variable"` font with no bundled face
**silently falls back to a system font** (build prints `⚠ brand font won't render`).
Use a house family (already bundled) or add one latin variable `@font-face` — never
`import "@fontsource-variable/<id>/index.css"`. Full recipe + verification in
`references/brands.md`.

## Make a deck interactive (live plugins)

Plugins add live, synced audience interaction; offline the deck still builds and shows
a static fallback. They are **not in the registry** — don't `registry list` for them.
The built-ins:

- **poll** (`@liebstoeckel/plugin-poll`) — live voting; results update in real time.
- **qa** (`@liebstoeckel/plugin-qa`) — audience asks + upvotes questions from any slide;
  presenter moderates.
- **reactions** (`@liebstoeckel/plugin-reactions`) — ephemeral floating emoji over the deck.

Adding one is: `liebstoeckel install` the package, register it on `<Present plugins={[…]}>`, and place
`<Plugin id="…" props={…} />` on a slide — see `references/plugins.md`. To author a new
plugin, see `references/build-plugins.md`. To put the join QR on a slide (title or
"questions?" slide), place `<JoinCard />` from `@liebstoeckel/engine` (props `size`,
`label`, `fallback`); see `references/plugins.md`.

## Rules

- **Never invent component names, props, or data shapes** — read them from
  `registry list/view --json`. The registry is the source of truth.
- **Charts are owned source — adjust them to fit the use case.** After `add`, the
  `.tsx` lives in the deck's `charts/` and is the deck's code, not a package API.
  Prefer props for data, but freely edit the component itself (palette, series,
  annotations, labels, layout, motion) whenever the slide needs it — re-running `add`
  won't clobber your edits unless `--force`. Never import a chart from a package, and
  never treat its props as a hard limit.
- **Don't hand-write the final HTML** — author slides + components; let `build` render.
- **Pictures go in through `image add`**, never copied in as they come and never as an
  outside URL: it shrinks them and drops their location and camera data. Every
  `<Image>` gets alt text that says what the picture shows.
- **Never trust a deck on the user's behalf.** Building runs the deck's code; if a
  build fails with `untrusted deck`, do not blindly add `--trust` or
  `LIEBSTOECKEL_TRUST_BUILD=1` — ask the user, and only proceed once they confirm.
- Keep going until `build --check` passes; that is the definition of done.

## References

- `references/components.md` — component types in the registry, using scaffolded components/charts, data shapes, the `add` workflow.
- `references/authoring.md` — slide file conventions (MDX/TSX, notes, steps, layout, brands).
- `references/images.md` — the user's photos and logos: `image add`, `<Image>` (fit, focus, alt), markdown images, no outside URLs.
- `references/brands.md` — create a custom brand (typed `defineTheme` + `brandThemes`) and bundle fonts correctly (the silent-fallback trap).
- `references/editing.md` — editing decks: add/replace slides, swap charts, re-theme, eject.
- `references/plugins.md` — add live plugins (poll/qa/reactions): register, place, present live.
- `references/build-plugins.md` — author a custom plugin (`definePlugin`, state, surfaces, server).
- `references/dev-mode.md` — the `liebstoeckel dev` annotation live loop: poll for the user's in-browser annotations, apply them to slide source, reply.
- `references/troubleshooting.md` — the `build --check` loop and common errors.
- `references/cloud.md` — a cloud deck in a local folder: `attach`, its questions and codes, the deck id in `package.json`, `pull`/`dev --live`.
- `references/migrations/` — one guide per scaffold migration `doctor` can report (why, the manual edit, the opt-out).

Full reference docs: https://docs.liebstoeckel.app/llms.txt
