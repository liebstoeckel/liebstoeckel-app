# Changelog

## [0.5.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.4.1...cli-v0.5.0) (2026-12-15)

### Breaking changes

* **`export` speaks JSON like the other commands** when piped or with `--json`: one document on
  stdout, errors with a `code` and a `hint`; `--no-json` keeps the prose. Usage errors now exit
  with `2` instead of `1`. `export -o deck.pptx` writes a PowerPoint file (the format follows the
  extension: `.pdf`, `.pptx`, else PNG); before, it wrote PNGs into a folder of that name.
* **The CLI's pinned Bun is 1.4.5** (it fixes a use-after-free in HTTP/3 header decoding). The
  default builds come with the CLI; a variant installed next to it (musl, baseline) has to be
  installed again at 1.4.5.
* **The stored sign-in goes only to the server it was made for.** Every command that sends it
  checks the destination first; a different server, named by `--api`, a deck's `package.json`
  or a copied `.liebstoeckel/sync.json`, is refused with `server_mismatch` before anything is
  sent. `login --api` refuses plain `http` except on `localhost`, `127.0.0.1` and `[::1]`
  (`insecure_server`). This only matters against a control plane of your own; the hosted
  service is not open yet.
* **`@liebstoeckel/components` moves to a new minor.** A deck that lists it as `^0.3.4` does not
  reach it with `bun update`; `liebstoeckel update` moves it with the rest.

See [Upgrading to 0.5](https://docs.liebstoeckel.app/guides/upgrading-to-0-5/) for each of
them.

### Features

* **Hand editing in `liebstoeckel dev`.** Type into a slide, drag and resize its parts, add text
  boxes, pictures, shapes, lines, tables and charts, start a slide from a gallery of layouts or
  change a slide's layout, format text with the brand's palette. Every edit is written to the
  slide's own file, TSX or MDX, so the source stays the deck
  ([Dev mode](https://docs.liebstoeckel.app/guides/dev-mode/)).
* **PowerPoint export.** `liebstoeckel export -o talk.pptx` (or `--format pptx`) writes an
  editable file: the brand as the master, each layout as a slide layout with named
  placeholders, text, lists, tables, charts and pictures as native elements, steps as on-click
  builds, transitions; slides drawn by their own code are walked into native text, shapes and
  pictures (`--slide-pictures` keeps them as one picture each).
* **PowerPoint import.** `liebstoeckel import talk.pptx` turns a presentation into a deck, a
  slide file per slide, with its layouts, pictures, charts, tables and brand; importing a file
  you exported back into its deck (`--dir <deck>`) brings the edits made in PowerPoint into the
  slide files, also on slides drawn by code. `--dry` lists what it would add, change and
  remove. See [PowerPoint in and out](https://docs.liebstoeckel.app/guides/powerpoint/).
* **Pictures.** `liebstoeckel image add <file>` takes a picture into the deck (the type read
  from its bytes, turned upright, capped in size, with location, time and camera data
  dropped), and the `Image` component and Markdown images show it; the built file holds each
  picture once.
* **`attach` and `dev --live` (cloud, coming soon).** `liebstoeckel attach <deck id>` clones a
  cloud deck into a folder, or continues in the folder that has it, and runs `dev --live` there.
  The deck id is kept in the deck's `package.json` and read first by `push`, `pull`, `sync` and
  `dev --live`; `dev --live --org` picks the workspace, and a linked deck is found in any of
  yours.
* **`liebstoeckel install`** installs a deck's dependencies, or adds packages, with the CLI's own
  Bun and without running install scripts. It came with 0.4.0 and is listed here for the first
  time.
* **Agents are recognised.** The CLI tells whether a person or an agent (Claude Code, Codex,
  Cursor, Gemini CLI, or one named by `AI_AGENT`) runs it; `--as "<name>"` or
  `LIEBSTOECKEL_AGENT` names one that sets nothing, `--as person` forces a person, and
  `liebstoeckel doctor` shows the result.
* **`update` links every upgrade page the move crosses**, 0.4 and 0.5 in order.
* **Skip a slide when presenting** with `{ slide, skip: true }` in the deck's list.
* The agent skill covers hand editing, the free layer and the PowerPoint commands.

### Bug Fixes

* `dev --live` keeps edits made in the cloud deck while it starts (before, the folder's older
  copy could undo them and delete a slide added meanwhile).
* `dev --live`, `pull` and picture uploads never read, write or delete through a symbolic link;
  such a file is skipped with a notice.
* `add` and `new` check the stored sign-in like every other command before reading from a
  workspace.
* The CLI declares `@liebstoeckel/components`, which `import` resolves; under a strict install
  layout (pnpm with `hoist=false`, Bun's isolated installs) importing a file with charts failed
  with "Cannot find module".


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/build bumped to 0.5.0
    * @liebstoeckel/components bumped to 0.5.0
    * @liebstoeckel/dev-server bumped to 0.5.0
    * @liebstoeckel/engine bumped to 0.5.0
    * @liebstoeckel/live-server bumped to 0.5.0
    * @liebstoeckel/pptx bumped to 0.5.0
    * @liebstoeckel/present-relay bumped to 0.5.0
    * @liebstoeckel/registry bumped to 0.5.0
    * @liebstoeckel/theme bumped to 0.5.0
    * @liebstoeckel/thumbnails bumped to 0.5.0

## [0.4.1](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.4.0...cli-v0.4.1) (2026-10-25)


### Features

* a slide can set props for the deck's backdrop ([ff57bb8](https://github.com/liebstoeckel/liebstoeckel-app/commit/ff57bb8a4cb73008b5e65cc6cf5e940f0b27a950))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/build bumped to 0.4.1
    * @liebstoeckel/dev-server bumped to 0.4.1
    * @liebstoeckel/engine bumped to 0.4.1
    * @liebstoeckel/live-server bumped to 0.4.1
    * @liebstoeckel/present-relay bumped to 0.4.1
    * @liebstoeckel/thumbnails bumped to 0.4.1

## [0.4.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.12...cli-v0.4.0) (2026-10-22)


### Features

* a clean upgrade path from 0.3 to 0.4 ([422ad7d](https://github.com/liebstoeckel/liebstoeckel-app/commit/422ad7db744d1731f1bb302a748c24395015781f))
* build and serve every deck with one esbuild build core ([ada3471](https://github.com/liebstoeckel/liebstoeckel-app/commit/ada34711663dc02d985daa46e1a1913872cab7bd))
* the CLI runs on its own pinned Bun from npm ([4724e57](https://github.com/liebstoeckel/liebstoeckel-app/commit/4724e572903a8e366ad5c92f82019c6b62170c95))


### Bug Fixes

* **cli:** find the pinned Bun after Oven's bun package moved it ([8dfc8fc](https://github.com/liebstoeckel/liebstoeckel-app/commit/8dfc8fcfa14c80339ae3dc59ff5c9991548537ae))
* problems found testing the 0.4.0 release candidate ([fd5f138](https://github.com/liebstoeckel/liebstoeckel-app/commit/fd5f1385ba0f3039a01d2d3f77672f1fee15fe79))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/build bumped to 0.4.0
    * @liebstoeckel/dev-server bumped to 0.4.0
    * @liebstoeckel/engine bumped to 0.4.0
    * @liebstoeckel/live-server bumped to 0.4.0
    * @liebstoeckel/present-relay bumped to 0.4.0
    * @liebstoeckel/registry bumped to 0.4.0
    * @liebstoeckel/theme bumped to 0.4.0
    * @liebstoeckel/thumbnails bumped to 0.4.0

## [0.3.12](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.11...cli-v0.3.12) (2026-08-31)


### Bug Fixes

* **cli:** await the CLI entrypoints instead of floating them ([1e45993](https://github.com/liebstoeckel/liebstoeckel-app/commit/1e45993005436c6efcf68f3b2200d5fb9eefdeb1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/dev-server bumped to 0.3.2
    * @liebstoeckel/engine bumped to 0.3.10
    * @liebstoeckel/live-server bumped to 0.3.10
    * @liebstoeckel/present-relay bumped to 0.3.10
    * @liebstoeckel/thumbnails bumped to 0.3.10

## [0.3.11](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.10...cli-v0.3.11) (2026-08-31)


### Features

* **cli:** liebstoeckel update command, skill self-heal, doctor staleness ([305e523](https://github.com/liebstoeckel/liebstoeckel-app/commit/305e523244b22f7b1319f46d1778920b4ebfaa2e))
* **cli:** scaffold-migration registry with doctor surface and dev auto-patch ([1d182be](https://github.com/liebstoeckel/liebstoeckel-app/commit/1d182be76937a38e72c88e7b80ae0e80688932f5))
* **cli:** update warns when scope packages resolve to multiple versions ([e3cb4ce](https://github.com/liebstoeckel/liebstoeckel-app/commit/e3cb4ce6500b1b802585893b2c6319752d180c43))
* **dev-mode:** add-slide requests from the sidebar's slide list ([5fcec49](https://github.com/liebstoeckel/liebstoeckel-app/commit/5fcec49c508c6a3d35376a5486fb8ce7e4c02493))
* **dev-mode:** shell at /, plain deck at /deck ([4fa5934](https://github.com/liebstoeckel/liebstoeckel-app/commit/4fa59341cba73b03766cb975417c30eb7f05d46b))
* **dev-mode:** shell page with the sidebar beside the deck frame, postMessage bridge, stage-relative coordinates ([6c8e8da](https://github.com/liebstoeckel/liebstoeckel-app/commit/6c8e8da5cf70e5f71f012c37ede9c6275e6d4891))
* **dev-server:** local dev mode with annotation drawer and agent poll loop ([b8fabac](https://github.com/liebstoeckel/liebstoeckel-app/commit/b8fabac25a8bbd5975a28d5af60f49237cfa643e))
* **dev-server:** publish dev mode with the CLI ([6501103](https://github.com/liebstoeckel/liebstoeckel-app/commit/6501103c8216a22bf7fef044049105c0c348e66b))
* **dev:** slide edits keep deck state across hot reloads ([8070875](https://github.com/liebstoeckel/liebstoeckel-app/commit/8070875a89e273d7d02a45b405c92f30b31c7733))
* **skill:** route agents to dev mode from the deck skill ([c7020b8](https://github.com/liebstoeckel/liebstoeckel-app/commit/c7020b87e471feecf92c2f42a6e401f02fdbff92))


### Bug Fixes

* **cli:** update bypasses bun's manifest cache (--no-cache) ([f4b3b12](https://github.com/liebstoeckel/liebstoeckel-app/commit/f4b3b1244c548ff13de20fa1ba7735cc6fdaf1ab))
* **cli:** update covers the CLI's own install root and really refreshes the skill ([a63cebf](https://github.com/liebstoeckel/liebstoeckel-app/commit/a63cebffce885ed344fbe3db341f2c1215dac018))
* **dev-mode:** pre-merge review fixes across protocol, sidebar, migrations, and release wiring ([f2e187a](https://github.com/liebstoeckel/liebstoeckel-app/commit/f2e187aae3181d1dd3a3af3365cdc7ea31ac2462))
* **dev-mode:** the shell reloads itself after a server restart, leases last five minutes, presence outlives a reply ([e424ace](https://github.com/liebstoeckel/liebstoeckel-app/commit/e424ace028bff346edc453edbd7d6ce4da2c970b))
* **dev-mode:** whole-tree revert snapshots, request index chain, migration and loader hardening ([2124565](https://github.com/liebstoeckel/liebstoeckel-app/commit/2124565c069920744d370e01a1b55bbc2ca93f8e))
* **thumbnails:** make Chrome work on Windows (raw-CDP transport + detection hardening) ([e055e23](https://github.com/liebstoeckel/liebstoeckel-app/commit/e055e2375ff17e9028de438dda117d7ee5a23a67))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/dev-server bumped to 0.3.1
    * @liebstoeckel/engine bumped to 0.3.9
    * @liebstoeckel/live-server bumped to 0.3.9
    * @liebstoeckel/present-relay bumped to 0.3.9
    * @liebstoeckel/registry bumped to 0.3.5
    * @liebstoeckel/theme bumped to 0.3.4
    * @liebstoeckel/thumbnails bumped to 0.3.9

## [0.3.10](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.9...cli-v0.3.10) (2026-07-26)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.3.8
    * @liebstoeckel/live-server bumped to 0.3.8
    * @liebstoeckel/present-relay bumped to 0.3.8
    * @liebstoeckel/thumbnails bumped to 0.3.8

## [0.3.9](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.8...cli-v0.3.9) (2026-06-30)


### Features

* **cli:** add `doctor` command to diagnose and configure build environment ([582325c](https://github.com/liebstoeckel/liebstoeckel-app/commit/582325cb48ce203f60a86a844f6cbda942fb19da))
* **cli:** add Bun version preflight and pin interpreter in shell-outs ([bea0bd0](https://github.com/liebstoeckel/liebstoeckel-app/commit/bea0bd0bd14786d685e39742cd106c443ea52690))
* **cli:** add scoped skill installation with `--scope` and safeguard against cwd pollution ([c1d7ca1](https://github.com/liebstoeckel/liebstoeckel-app/commit/c1d7ca135ebb4250a925ee81d4a06667f28bdcb7))
* **engine:** detect font bundling issues in builds, warn on silent fallbacks ([f667e16](https://github.com/liebstoeckel/liebstoeckel-app/commit/f667e161058649816119365158862e20ae03f6fe))


### Bug Fixes

* **cli:** accept prerelease/canary Bun builds in version preflight ([1485975](https://github.com/liebstoeckel/liebstoeckel-app/commit/14859751c05bf50f3b630b7d82feb3d563a32e17))
* **cli:** doctor exits non-zero when Bun is unsatisfied ([59c26d4](https://github.com/liebstoeckel/liebstoeckel-app/commit/59c26d4d4eec0171a00b9ed405b61b321719d34f))
* **cli:** pin `doctor --install-chromium` to playwright-core's version ([3d645b1](https://github.com/liebstoeckel/liebstoeckel-app/commit/3d645b12b25d66fcbe018ac6e4fea60a79a3b25f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.3.7
    * @liebstoeckel/live-server bumped to 0.3.7
    * @liebstoeckel/present-relay bumped to 0.3.7
    * @liebstoeckel/thumbnails bumped to 0.3.7

## [0.3.8](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.7...cli-v0.3.8) (2026-06-24)


### Bug Fixes

* **cli:** drop stale "not on npm yet" install note ([fb557d9](https://github.com/liebstoeckel/liebstoeckel-app/commit/fb557d9c786969cbd173f84cf9ee2ba1bd42cd86))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.3.6
    * @liebstoeckel/live-server bumped to 0.3.6
    * @liebstoeckel/present-relay bumped to 0.3.6
    * @liebstoeckel/thumbnails bumped to 0.3.6

## [0.3.7](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.6...cli-v0.3.7) (2026-06-22)


### Features

* **build:** caret cross-dep ranges + single-copy guard ((internal ADR)) ([d3a9e28](https://github.com/liebstoeckel/liebstoeckel-app/commit/d3a9e28049b79b7ffed66ecae2ba8fd7be2932ce))
* **build:** stamp engine + CLI versions into built decks ([fd3422f](https://github.com/liebstoeckel/liebstoeckel-app/commit/fd3422f8fa53fd43f9b7eb3c7672582f05137d52))
* **cli:** add skills for live plugins and custom plugin authoring ([4b51842](https://github.com/liebstoeckel/liebstoeckel-app/commit/4b518424a18feb4c52420bd9acc69ad3d85fe6ea))
* **cli:** gate building an untrusted deck and warn on speaker notes ([b1b42f2](https://github.com/liebstoeckel/liebstoeckel-app/commit/b1b42f2d0305a8e54d48570679473049a8e8be60))


### Bug Fixes

* address pre-1.0 release QA findings across CLI, engine, docs ([598b41f](https://github.com/liebstoeckel/liebstoeckel-app/commit/598b41f2cf5812638a3426a4930c24e9500a469e))
* **cli:** compare registry origins before attaching the cloud token ([99e928b](https://github.com/liebstoeckel/liebstoeckel-app/commit/99e928b72d2aab040253e931f091b323f2ecb998))
* **cli:** frame deck-trust as a human decision, stop advertising --trust to agents ([36acc71](https://github.com/liebstoeckel/liebstoeckel-app/commit/36acc716394409a7bdf6d01cea069d03590e4cbc))
* **oss-release:** clear pre-release review blockers across OSS packages ([fd55fb0](https://github.com/liebstoeckel/liebstoeckel-app/commit/fd55fb00715fdb4a9aaf9fe49f75240932d1fc8f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.3.5
    * @liebstoeckel/live-server bumped to 0.3.5
    * @liebstoeckel/present-relay bumped to 0.3.5
    * @liebstoeckel/registry bumped to 0.3.4
    * @liebstoeckel/thumbnails bumped to 0.3.5

## [0.3.6](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.5...cli-v0.3.6) (2026-06-13)


### Features

* **engine,cli:** embed bundle-time third-party license notices in every deck ([c165bf2](https://github.com/liebstoeckel/liebstoeckel-app/commit/c165bf284168b19a34779a79a4dd59656de55429))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.3.4
    * @liebstoeckel/live-server bumped to 0.3.4
    * @liebstoeckel/present-relay bumped to 0.3.4
    * @liebstoeckel/thumbnails bumped to 0.3.4

## [0.3.5](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.4...cli-v0.3.5) (2026-06-13)


### Features

* **cli:** label cloud commands as coming soon ([ed26d0d](https://github.com/liebstoeckel/liebstoeckel-app/commit/ed26d0d6a7ec1c5f80aa74c6402ac8b8899febb4))
* **cli:** update reminder, skill staleness warning, and `skill update` ([372b3c0](https://github.com/liebstoeckel/liebstoeckel-app/commit/372b3c05aece2a2ab6255ecdb706c1b09673cd46))

## [0.3.4](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.3...cli-v0.3.4) (2026-06-09)


### Bug Fixes

* **cli:** scaffold depRange fails loud instead of guessing the CLI version ([c58f42b](https://github.com/liebstoeckel/liebstoeckel-app/commit/c58f42b27816eabb76352333e60d038d587631d8))

## [0.3.3](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.2...cli-v0.3.3) (2026-06-09)


### Bug Fixes

* **mirror:** neutralize private refs + public-safe config in OSS mirror ([7c9f0cb](https://github.com/liebstoeckel/liebstoeckel-app/commit/7c9f0cbf786bc95b5e80f10e00da946b3589e51c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.3.3
    * @liebstoeckel/live-server bumped to 0.3.3
    * @liebstoeckel/present-relay bumped to 0.3.3
    * @liebstoeckel/registry bumped to 0.3.3
    * @liebstoeckel/theme bumped to 0.3.3
    * @liebstoeckel/thumbnails bumped to 0.3.3

## [0.3.2](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.1...cli-v0.3.2) (2026-06-07)


### Miscellaneous Chores

* **cli:** Synchronize liebstoeckel versions


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.3.2
    * @liebstoeckel/live-server bumped to 0.3.2
    * @liebstoeckel/present-relay bumped to 0.3.2
    * @liebstoeckel/registry bumped to 0.3.2
    * @liebstoeckel/theme bumped to 0.3.2
    * @liebstoeckel/thumbnails bumped to 0.3.2

## [0.3.1](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.3.0...cli-v0.3.1) (2026-06-07)


### ⚠ BREAKING CHANGES

* npm scope, CLI binary, env vars and runtime globals renamed.

### Features

* **agent:** agent-readable CLI/registry + liebstoeckel-deck skill ((internal ADR)/0045) ([a760569](https://github.com/liebstoeckel/liebstoeckel-app/commit/a760569749e40cbc85a96c5d187e375221cabb01))
* **brand:** carry the viz (chart-series) palette in org brands ((internal ticket)) ([df9e825](https://github.com/liebstoeckel/liebstoeckel-app/commit/df9e825357561dc0302b368a2448ef891554e364))
* **brand:** font catalog — pulled brands import + install their [@fontsource](https://github.com/fontsource) webfonts ((internal ADR)) ([406cd8f](https://github.com/liebstoeckel/liebstoeckel-app/commit/406cd8f376f3324504f27973f1bd2fe1e76c4a7f))
* **brand:** the org as an authenticated registry; shared brands as items ((internal ADR)) ([a114adf](https://github.com/liebstoeckel/liebstoeckel-app/commit/a114adf10a0d4346e83e54545c9960f279e4647c))
* **cli:** liebstoeckel login (device flow) + push (deck upload) ([911f810](https://github.com/liebstoeckel/liebstoeckel-app/commit/911f810bc14cadd57862b6826f587833ab2b2436))
* **cli:** scaffold real ^version deck deps; version framework 0.1.0 ((internal ADR)) ([ebf6b82](https://github.com/liebstoeckel/liebstoeckel-app/commit/ebf6b82acda1f8f274cd3dd42b822a1b88968e68))
* **cli:** umbrella present-it CLI with deck scaffolding ([92e03b0](https://github.com/liebstoeckel/liebstoeckel-app/commit/92e03b0b23f213bbf53261abb21fd74535a533d3))
* **cli:** uniform deck targeting — cwd default + --dir override ((internal ADR)) ([1d8ddf5](https://github.com/liebstoeckel/liebstoeckel-app/commit/1d8ddf538d2c59265b29d8d81dbd73775dd9b8d2))
* **control-plane:** teams — organizations, members, roles & deck metadata ((internal ADR)/0054) ([6444374](https://github.com/liebstoeckel/liebstoeckel-app/commit/6444374578509157f6692e955c6fbf47abd43ca9))
* **deck:** build output as &lt;slug&gt;.html + server-side title precedence ((internal ADR)) ([968ec51](https://github.com/liebstoeckel/liebstoeckel-app/commit/968ec513e017002fbeef03c76d72c3961156c406))
* **decks:** versioning — update-in-place at a stable URL ((internal ADR)) ([bc87aba](https://github.com/liebstoeckel/liebstoeckel-app/commit/bc87aba16e96d99fd8fd2e8c169412eda7fbb9a8))
* **engine,cli:** inline source package — compiled decks are ejectable ((internal ADR)) ([370fba0](https://github.com/liebstoeckel/liebstoeckel-app/commit/370fba0078b77c7dc8122c2d3e8045ebedfc888a))
* **export:** PNG/PDF slide export — single slide, range, or whole deck ([430a687](https://github.com/liebstoeckel/liebstoeckel-app/commit/430a687704ba94910317e7d15ec78142f199903d))
* **registry:** shadcn-style component registry + visx chart gallery ([00fd894](https://github.com/liebstoeckel/liebstoeckel-app/commit/00fd8944f888a990afe6d4dfef5463478d6324cd))
* **saas:** view analytics, custom share controls, plan entitlements & CLI org targeting ([73a7ec4](https://github.com/liebstoeckel/liebstoeckel-app/commit/73a7ec48aff4bfe7b9d816640ecd901a30e086ce))
* **theme:** liebstoeckel "Noir" house brand + Schibsted font ([c8549b6](https://github.com/liebstoeckel/liebstoeckel-app/commit/c8549b64f18d12a811983188cc598e2e09b1f51b))


### Bug Fixes

* **cli:** `new` scaffolds into the cwd (./&lt;name&gt;), not ./presentations/&lt;name&gt; ([244f37c](https://github.com/liebstoeckel/liebstoeckel-app/commit/244f37cfc5c5ae202308aaa107306c95d0ea5d8f))
* **cli:** fix --help on subcommands + docs/usability papercuts (audit) ([b68882b](https://github.com/liebstoeckel/liebstoeckel-app/commit/b68882beaa60a714ac215e3124f13a7209a74b35))
* **cli:** scaffold reads each dep's own version (independent versioning) ([28b3bf5](https://github.com/liebstoeckel/liebstoeckel-app/commit/28b3bf55dae06391f2d95824cc1207f8b84f3839))
* **deps:** keep exact workspace pins for cross-deps (revert caret) ([6526a68](https://github.com/liebstoeckel/liebstoeckel-app/commit/6526a68b799a724bfbe6e9467e79d531c9227cb5))
* **deps:** use caret ranges for workspace cross-deps ([3675d30](https://github.com/liebstoeckel/liebstoeckel-app/commit/3675d30829a97ffcf9a47c4e8d9f9f505d86b4a4))


### Miscellaneous Chores

* force release 0.3.1 (supersede broken 0.3.0 closure) ([87f1142](https://github.com/liebstoeckel/liebstoeckel-app/commit/87f1142a44d814ab86f2112a2e9c8dcd705fb57c))


### Code Refactoring

* rename present-it → liebstoeckel ([1c1dba6](https://github.com/liebstoeckel/liebstoeckel-app/commit/1c1dba6e34502aff8df6bab2f1183ef40bc83a0b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.3.1
    * @liebstoeckel/live-server bumped to 0.3.1
    * @liebstoeckel/present-relay bumped to 0.3.1
    * @liebstoeckel/registry bumped to 0.3.1
    * @liebstoeckel/theme bumped to 0.3.1
    * @liebstoeckel/thumbnails bumped to 0.3.1

## [0.3.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.2.1...cli-v0.3.0) (2026-06-07)


### Bug Fixes

* **deps:** keep exact workspace pins for cross-deps (revert caret) ([6526a68](https://github.com/liebstoeckel/liebstoeckel-app/commit/6526a68b799a724bfbe6e9467e79d531c9227cb5))
* **deps:** use caret ranges for workspace cross-deps ([3675d30](https://github.com/liebstoeckel/liebstoeckel-app/commit/3675d30829a97ffcf9a47c4e8d9f9f505d86b4a4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.3.0
    * @liebstoeckel/live-server bumped to 0.3.0
    * @liebstoeckel/present-relay bumped to 0.3.0
    * @liebstoeckel/registry bumped to 0.3.0
    * @liebstoeckel/theme bumped to 0.3.0
    * @liebstoeckel/thumbnails bumped to 0.3.0

## [0.2.1](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.2.0...cli-v0.2.1) (2026-06-07)


### Features

* **brand:** carry the viz (chart-series) palette in org brands ((internal ticket)) ([df9e825](https://github.com/liebstoeckel/liebstoeckel-app/commit/df9e825357561dc0302b368a2448ef891554e364))
* **brand:** font catalog — pulled brands import + install their [@fontsource](https://github.com/fontsource) webfonts ((internal ADR)) ([406cd8f](https://github.com/liebstoeckel/liebstoeckel-app/commit/406cd8f376f3324504f27973f1bd2fe1e76c4a7f))
* **deck:** build output as &lt;slug&gt;.html + server-side title precedence ((internal ADR)) ([968ec51](https://github.com/liebstoeckel/liebstoeckel-app/commit/968ec513e017002fbeef03c76d72c3961156c406))


### Bug Fixes

* **cli:** fix --help on subcommands + docs/usability papercuts (audit) ([b68882b](https://github.com/liebstoeckel/liebstoeckel-app/commit/b68882beaa60a714ac215e3124f13a7209a74b35))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.2.1
    * @liebstoeckel/live-server bumped to 0.2.1
    * @liebstoeckel/present-relay bumped to 0.2.1
    * @liebstoeckel/thumbnails bumped to 0.2.1

## [0.2.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/cli-v0.1.0...cli-v0.2.0) (2026-06-02)


### ⚠ BREAKING CHANGES

* npm scope, CLI binary, env vars and runtime globals renamed.

### Features

* **agent:** agent-readable CLI/registry + liebstoeckel-deck skill ((internal ADR)/0045) ([a760569](https://github.com/liebstoeckel/liebstoeckel-app/commit/a760569749e40cbc85a96c5d187e375221cabb01))
* **brand:** the org as an authenticated registry; shared brands as items ((internal ADR)) ([a114adf](https://github.com/liebstoeckel/liebstoeckel-app/commit/a114adf10a0d4346e83e54545c9960f279e4647c))
* **cli:** liebstoeckel login (device flow) + push (deck upload) ([911f810](https://github.com/liebstoeckel/liebstoeckel-app/commit/911f810bc14cadd57862b6826f587833ab2b2436))
* **cli:** scaffold real ^version deck deps; version framework 0.1.0 ((internal ADR)) ([ebf6b82](https://github.com/liebstoeckel/liebstoeckel-app/commit/ebf6b82acda1f8f274cd3dd42b822a1b88968e68))
* **cli:** umbrella present-it CLI with deck scaffolding ([92e03b0](https://github.com/liebstoeckel/liebstoeckel-app/commit/92e03b0b23f213bbf53261abb21fd74535a533d3))
* **cli:** uniform deck targeting — cwd default + --dir override ((internal ADR)) ([1d8ddf5](https://github.com/liebstoeckel/liebstoeckel-app/commit/1d8ddf538d2c59265b29d8d81dbd73775dd9b8d2))
* **control-plane:** teams — organizations, members, roles & deck metadata ((internal ADR)/0054) ([6444374](https://github.com/liebstoeckel/liebstoeckel-app/commit/6444374578509157f6692e955c6fbf47abd43ca9))
* **decks:** versioning — update-in-place at a stable URL ((internal ADR)) ([bc87aba](https://github.com/liebstoeckel/liebstoeckel-app/commit/bc87aba16e96d99fd8fd2e8c169412eda7fbb9a8))
* **engine,cli:** inline source package — compiled decks are ejectable ((internal ADR)) ([370fba0](https://github.com/liebstoeckel/liebstoeckel-app/commit/370fba0078b77c7dc8122c2d3e8045ebedfc888a))
* **export:** PNG/PDF slide export — single slide, range, or whole deck ([430a687](https://github.com/liebstoeckel/liebstoeckel-app/commit/430a687704ba94910317e7d15ec78142f199903d))
* **registry:** shadcn-style component registry + visx chart gallery ([00fd894](https://github.com/liebstoeckel/liebstoeckel-app/commit/00fd8944f888a990afe6d4dfef5463478d6324cd))
* **saas:** view analytics, custom share controls, plan entitlements & CLI org targeting ([73a7ec4](https://github.com/liebstoeckel/liebstoeckel-app/commit/73a7ec48aff4bfe7b9d816640ecd901a30e086ce))
* **theme:** liebstoeckel "Noir" house brand + Schibsted font ([c8549b6](https://github.com/liebstoeckel/liebstoeckel-app/commit/c8549b64f18d12a811983188cc598e2e09b1f51b))


### Bug Fixes

* **cli:** `new` scaffolds into the cwd (./&lt;name&gt;), not ./presentations/&lt;name&gt; ([244f37c](https://github.com/liebstoeckel/liebstoeckel-app/commit/244f37cfc5c5ae202308aaa107306c95d0ea5d8f))
* **cli:** scaffold reads each dep's own version (independent versioning) ([28b3bf5](https://github.com/liebstoeckel/liebstoeckel-app/commit/28b3bf55dae06391f2d95824cc1207f8b84f3839))


### Code Refactoring

* rename present-it → liebstoeckel ([1c1dba6](https://github.com/liebstoeckel/liebstoeckel-app/commit/1c1dba6e34502aff8df6bab2f1183ef40bc83a0b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.2.0
    * @liebstoeckel/live-server bumped to 0.2.0
    * @liebstoeckel/present-relay bumped to 0.2.0
    * @liebstoeckel/registry bumped to 0.1.1
    * @liebstoeckel/theme bumped to 0.2.0
    * @liebstoeckel/thumbnails bumped to 0.2.0
