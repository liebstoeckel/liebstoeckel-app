# @liebstoeckel/cli

> The `liebstoeckel` command. Scaffold, develop, build, and present decks.

Part of [liebstoeckel](https://liebstoeckel.app), a code-first presentation framework. You write decks in MDX and TSX and build them into a single self-contained HTML file with no server or runtime dependencies. The same file works offline, and when you host it the deck runs a live session between the presenter and the audience. Built on Bun, React 19, Motion, and Tailwind v4.

> **Status: experimental, pre-1.0.** liebstoeckel is an evolving experiment, not yet production-ready. Before 1.0, breaking changes can land in any release without a major-version bump, so pin an exact version if you depend on it.

This is the umbrella CLI. One binary scaffolds a deck, runs a hot-reloading dev server where you edit text and move parts by hand on the slide, builds the single-file HTML, captures thumbnails, exports to PNG, PDF or an editable PowerPoint file and imports `.pptx` files, and drives live presenter mode.

## Install

```sh
npm install -g @liebstoeckel/cli   # or: bun add -g @liebstoeckel/cli
# …or run it without installing:
npx @liebstoeckel/cli <command>    # or: bunx @liebstoeckel/cli <command>
```

> Needs **Node.js 18+** (or any Bun) to start. The CLI runs on its own Bun, one exact version
> installed from npm with it (Oven's `@oven/bun-<platform>` packages), never on a `bun` you
> have installed. `liebstoeckel --version` shows which one runs. The other `@liebstoeckel/*`
> packages, when you run them yourself without the CLI, need Bun 1.4 or newer.

## Commands

```sh
liebstoeckel new <name>          # scaffold a new deck in ./<name>
liebstoeckel add <name>...       # copy registry items (charts, …) into a deck as owned source
liebstoeckel install [pkg...]    # install a deck's dependencies, or add npm packages, with the CLI's Bun
liebstoeckel registry list|view  # browse the chart/component registry (--json for agents)
liebstoeckel build [dir]         # build a deck into one self-contained .html (+ thumbnails)
liebstoeckel eject <deck.html>   # recover a built deck's editable source
liebstoeckel dev [--dir <deck>]  # hot reload, hand editing on the slide, the sidebar an agent applies
liebstoeckel dev poll            # agent side: wait for an annotation batch, or reply to one
liebstoeckel doctor [--dir <deck>]   # environment + scaffold-migration check
liebstoeckel update [--dir <deck>]   # move the deck's packages, the global CLI and the skill to this release
liebstoeckel pack [dir]          # inspect or emit the source a build embeds
liebstoeckel licenses [dir]      # report the third-party licenses bundled into a deck
liebstoeckel image add <file>    # add a picture to assets/: upright, smaller, without its metadata
liebstoeckel live <deck|dir>     # present live (LAN, or through a --relay)
liebstoeckel relay               # run a public relay server for WAN presenting
liebstoeckel thumbs <deck.html>  # (re)generate thumbnails for a built deck
liebstoeckel export [deck|dir]   # export slides to PNG or PDF, or the deck to an editable .pptx
liebstoeckel import <file.pptx>  # a .pptx as a new deck, or an exported deck's edits taken back
liebstoeckel skill install       # install the agent skill for deck authoring
liebstoeckel login|push|pull|attach|sync|orgs|decks|folders|brand   # liebstoeckel cloud (coming soon)

liebstoeckel <deck|dir>          # shorthand for: liebstoeckel live <deck>
```

`dev` serves the deck with hot reload beside the annotation sidebar an agent can act on, and lets you type into the slide's text, move and resize its parts, with every edit written into the slide's source file; see the [dev mode guide](https://docs.liebstoeckel.app/guides/dev-mode/). `export --format pptx` and `import` are the [PowerPoint round trip](https://docs.liebstoeckel.app/guides/powerpoint/): what someone changed in PowerPoint comes back into the deck, and what they did not touch stays as it was. A deck's own `bun run dev` is the plain hot-reload server without the sidebar.

The bin is installed as both `liebstoeckel` and the short alias `lst`. `dev`, `live`, `relay` and `thumbs` hand off to a sibling package; `export` and `import` are thin commands over `@liebstoeckel/thumbnails` and `@liebstoeckel/pptx`; the rest are implemented here. Every command has its own `--help`. The authoritative command and flag reference lives at [docs.liebstoeckel.app/reference/cli](https://docs.liebstoeckel.app/reference/cli/).

## Architecture

The CLI is a [citty](https://github.com/unjs/citty) dispatcher. `src/cli.ts` defines one root command whose `subCommands` are lazy `() => import(…)` thunks, so a command only pulls in what it needs. `build` never loads the live server, and `live` never loads the bundler. The CLI itself holds almost no logic. It routes, and each command module does the work or hands off to a sibling package.

| File | Role |
|---|---|
| `src/cli.ts` | The `liebstoeckel`/`lst` bin. It builds the root citty command, prints best-effort update and skill reminders, and resolves the bare-path shorthand (`liebstoeckel <deck>` becomes `live`) before calling `runMain`. |
| `src/targeting.ts` | `looksLikeDeck()` decides whether a leading positional is a deck path, so the shorthand kicks in instead of citty reporting an unknown command. |
| `src/new.ts` | `new` scaffolds a deck from a template (`package.json` whose scripts call `liebstoeckel dev`/`build`, `index.html`, `main.tsx`, `slides/01-intro.tsx`) and bakes in the org's default brand when you're logged in. |
| `src/build.ts` | Holds `build`, `eject`, `pack`, and `licenses`. Each one calls into `@liebstoeckel/build`, `@liebstoeckel/engine` or `@liebstoeckel/thumbnails`. |
| `src/export.ts`, `src/import.ts` | `export` renders PNG and PDF through `@liebstoeckel/thumbnails` and writes a `.pptx` with `@liebstoeckel/pptx`; `import` reads a `.pptx` with `@liebstoeckel/pptx` into a new deck, or applies an exported file's edits to its deck. |
| `src/image.ts` | `image add`: promotes a picture with `promoteImage` from `@liebstoeckel/build/image` and writes it to the deck's `assets/`. |
| `src/add.ts`, `src/registry.ts` | Copy registry items into a deck as owned source, and browse the registry. |
| `src/skill.ts` | `skill install` and `skill update` write the version-pinned agent skill into a deck for each agent target. |
| `src/cloud.ts`, `src/library.ts`, `src/attach.ts`, `src/source.ts`, `src/creds.ts` | The cloud commands (`login` over the RFC 8628 device flow, plus `push`, `pull`, `sync`, `attach`, `orgs`, `decks`, `folders`, `brand`), the source sync behind them, and credential storage. The stored sign-in goes only to the server it was made for. |
| `src/update.ts` | The once-a-day update check and the "deck skill older than the CLI" reminder. Both write to stderr only, and stay quiet for `--json`, pipes, and CI. |

Where each command runs:

- Local commands are implemented in this package: `new`, `add`, `registry`, `skill`, the cloud commands, and `build`/`eject`/`pack`/`licenses`. `build` drives `buildDeck` from `@liebstoeckel/thumbnails/build`; `--check` uses `checkDeck`, `eject` and `pack` use `@liebstoeckel/engine/build/source-package`, and `licenses` reads `collectDeckLicenses` and `extractLicenses`.
- Delegated commands re-export a citty command straight out of a sibling package, so that package owns its own flags and `--help`: `live` (and the bare-deck shorthand) and `thumbs` come from `@liebstoeckel/live-server` and `@liebstoeckel/thumbnails`, `relay` comes from `@liebstoeckel/present-relay`, and `dev` from `@liebstoeckel/dev-server`.

## Upgrading

Move every `@liebstoeckel/*` package of a deck to the new release together with `liebstoeckel update`: before 1.0 a caret range does not cross a minor (`^0.3.4` stays on 0.3), so a plain `bun update` or `npm update` leaves the deck where it was. A deck bundles one copy of each package, so a deck that mixes releases fails to build. What changed: [Upgrading to 0.5](https://docs.liebstoeckel.app/guides/upgrading-to-0-5/), and from 0.3 [Upgrading to 0.4](https://docs.liebstoeckel.app/guides/upgrading-to-0-4/).

## Links

- [CLI reference](https://docs.liebstoeckel.app/reference/cli/) lists every command and flag
- [Getting started](https://docs.liebstoeckel.app/guides/getting-started/)
- [Homepage](https://liebstoeckel.app)
- [Source and issues](https://github.com/liebstoeckel/liebstoeckel-app)

Licensed under [MPL-2.0](https://github.com/liebstoeckel/liebstoeckel-app/blob/main/LICENSE).
