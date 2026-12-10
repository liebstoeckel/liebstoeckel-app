<!-- liebstoeckel:start -->
## Presentations (liebstoeckel)

This project builds presentation decks with **liebstoeckel** (code-first slides → one
self-contained HTML). To create or edit a deck, drive the `liebstoeckel` CLI:

- Discover charts: `liebstoeckel registry list --json`, then `liebstoeckel registry view <name> --json` for a component's exact `exports`, `props`, and `dataShape`.
- New deck: `liebstoeckel new <name> --dir presentations [--brand <brand>]` (creates `./presentations/<name>`; without `--dir`, `new` creates `./<name>` in the cwd).
- Scaffold a chart into a deck (owned source + deps): `liebstoeckel add <name> --dir <deck>`.
- A user's picture: `liebstoeckel image add <file> --name <name> --dir <deck> --json` (shrinks it, drops its metadata, writes `assets/`), then the printed `import` and `<Image src={...} alt="what it shows" />`.
- Validate (run in a loop until `ok:true`): `liebstoeckel build --check --dir <deck>`.
- Build / export: `liebstoeckel build <deck>` · `liebstoeckel export <deck> --format pdf -o deck.pdf` (printable handout: add `--page-size a4`).
- PowerPoint files: `liebstoeckel export --dir <deck> -o deck.pptx --json` (editable; slides drawn in code leave as text boxes, shapes and pictures of single elements, each chart one picture; the report says what is native, each picture's reason and the fonts to install; `--slide-pictures` for one picture per such slide) · `liebstoeckel import <file.pptx> --dir presentations --json` (a new deck) · `liebstoeckel import <file.pptx> --dir <deck> --dry --json` (an edited export back into its deck: show the user `plan` first).
- A cloud deck into a local folder: `liebstoeckel attach <deck id or workspace link> --json` (keeps running as `dev --live`). On `code: "attach_question"` ask the user which choice, then rerun with its `args`; on `not_logged_in` the user signs in, not you.
- Live plugins (not in the registry): `liebstoeckel install @liebstoeckel/plugin-poll` (or `-qa`/`-reactions`), register on `<Present plugins={[poll]}>`, place `<Plugin id="poll" props={{ … }} />`; present with `liebstoeckel live <deck>`.

Slides are MDX/TSX files in `<deck>/slides/`, listed in order in `main.tsx`; charts are
owned source in `<deck>/charts/`. Never invent component names or data shapes — read
them from `registry view`. Don't hand-write the final HTML; author slides and let
`build` render. Full guide: the `liebstoeckel-deck` skill, or https://docs.liebstoeckel.app/llms.txt
<!-- liebstoeckel:end -->
