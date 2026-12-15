# Changelog

## [0.5.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/dev-server-v0.4.1...dev-server-v0.5.0) (2026-12-15)

### Features

* **Hand editing** in `liebstoeckel dev` and in hosts that embed it: text typed into the slide,
  parts dragged, resized, aligned, snapped, reordered, hidden and deleted, a free layer of text
  boxes, pictures, shapes, lines, arrows, tables and charts on every layout and MDX slide, a new
  slide from a gallery of layouts, a slide's layout changed, properties for the slide and the
  selected part, the brand's palette with tints, underline and highlight, undo and redo, and a
  keyboard shortcut reference. Every edit is written to the slide's TSX or MDX file.
* A part the editor cannot change (a chart drawn in code, say) says why on hover and offers to
  note it for your agent.
* `dev --live` (cloud, coming soon): the deck id in `package.json`, a fresh clone that merges
  from the deck checkpoint it matches, presence that names each worker.

### Bug Fixes

* An undo or redo that no longer fits the file, after an outside change (an agent, an IDE
  save, a revert), is refused instead of landing at a stale place; the editor says that undo
  starts over for that file.
* Typed MDX prose that starts with "import" or "export" stays prose.
* MDX speaker notes in several paragraphs stay editable.
* `dev --live` keeps edits made while it starts, and never syncs through a symbolic link that
  leads out of the deck folder.
* A test fixture is no longer packed.


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/build bumped to 0.5.0
    * @liebstoeckel/components bumped to 0.5.0
    * @liebstoeckel/live-server bumped to 0.5.0
    * @liebstoeckel/registry bumped to 0.5.0
  * peerDependencies
    * @liebstoeckel/cli bumped to 0.5.0

## [0.4.1](https://github.com/liebstoeckel/liebstoeckel-app/compare/dev-server-v0.4.0...dev-server-v0.4.1) (2026-10-25)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/build bumped to 0.4.1
    * @liebstoeckel/live-server bumped to 0.4.1
  * peerDependencies
    * @liebstoeckel/cli bumped to 0.4.1

## [0.4.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/dev-server-v0.3.2...dev-server-v0.4.0) (2026-10-22)


### Features

* a clean upgrade path from 0.3 to 0.4 ([422ad7d](https://github.com/liebstoeckel/liebstoeckel-app/commit/422ad7db744d1731f1bb302a748c24395015781f))
* build and serve every deck with one esbuild build core ([ada3471](https://github.com/liebstoeckel/liebstoeckel-app/commit/ada34711663dc02d985daa46e1a1913872cab7bd))


### Bug Fixes

* drop a stray workspace from the lockfile, build a test's WebSocket key at run time ([e7ee3ad](https://github.com/liebstoeckel/liebstoeckel-app/commit/e7ee3ad6c396d32bcb97d032d72cc29862f559b4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/build bumped to 0.4.0
    * @liebstoeckel/live-server bumped to 0.4.0
  * peerDependencies
    * @liebstoeckel/cli bumped to 0.4.0

## [0.3.2](https://github.com/liebstoeckel/liebstoeckel-app/compare/dev-server-v0.3.1...dev-server-v0.3.2) (2026-08-31)


### Bug Fixes

* **cli:** await the CLI entrypoints instead of floating them ([1e45993](https://github.com/liebstoeckel/liebstoeckel-app/commit/1e45993005436c6efcf68f3b2200d5fb9eefdeb1))


### Dependencies

* The following workspace dependencies were updated
  * peerDependencies
    * @liebstoeckel/cli bumped to 0.3.12

## [0.3.1](https://github.com/liebstoeckel/liebstoeckel-app/compare/dev-server-v0.1.0...dev-server-v0.3.1) (2026-08-31)


### Features

* **cli:** scaffold-migration registry with doctor surface and dev auto-patch ([1d182be](https://github.com/liebstoeckel/liebstoeckel-app/commit/1d182be76937a38e72c88e7b80ae0e80688932f5))
* **dev-mode:** add-slide requests from the sidebar's slide list ([5fcec49](https://github.com/liebstoeckel/liebstoeckel-app/commit/5fcec49c508c6a3d35376a5486fb8ce7e4c02493))
* **dev-mode:** shell at /, plain deck at /deck ([4fa5934](https://github.com/liebstoeckel/liebstoeckel-app/commit/4fa59341cba73b03766cb975417c30eb7f05d46b))
* **dev-mode:** shell page with the sidebar beside the deck frame, postMessage bridge, stage-relative coordinates ([6c8e8da](https://github.com/liebstoeckel/liebstoeckel-app/commit/6c8e8da5cf70e5f71f012c37ede9c6275e6d4891))
* **dev-mode:** show the agent as working while it holds a leased batch ([2867a46](https://github.com/liebstoeckel/liebstoeckel-app/commit/2867a462bd79ad35773ed859720960f339881706))
* **dev-server:** local dev mode with annotation drawer and agent poll loop ([b8fabac](https://github.com/liebstoeckel/liebstoeckel-app/commit/b8fabac25a8bbd5975a28d5af60f49237cfa643e))
* **dev-server:** publish dev mode with the CLI ([6501103](https://github.com/liebstoeckel/liebstoeckel-app/commit/6501103c8216a22bf7fef044049105c0c348e66b))
* **dev-server:** React sidebar shell + dependency-free story runner ([157da37](https://github.com/liebstoeckel/liebstoeckel-app/commit/157da37c0249a8a75319668603ead41b1714917d))
* **dev-server:** sidebar on the house Noir/gold system, a11y and responsive hardening ([aafe052](https://github.com/liebstoeckel/liebstoeckel-app/commit/aafe052280243feed00d574f4cfd9ad581d004a3))


### Bug Fixes

* **dev-mode:** chained request order across batches, staged-batch send guard, revert of unreported files, re-exec signal forwarding ([2d0851c](https://github.com/liebstoeckel/liebstoeckel-app/commit/2d0851c3f01e92f42a226291b739f722e77724bc))
* **dev-mode:** pre-merge review fixes across protocol, sidebar, migrations, and release wiring ([f2e187a](https://github.com/liebstoeckel/liebstoeckel-app/commit/f2e187aae3181d1dd3a3af3365cdc7ea31ac2462))
* **dev-mode:** the shell reloads itself after a server restart, leases last five minutes, presence outlives a reply ([e424ace](https://github.com/liebstoeckel/liebstoeckel-app/commit/e424ace028bff346edc453edbd7d6ce4da2c970b))
* **dev-mode:** whole-tree revert snapshots, request index chain, migration and loader hardening ([2124565](https://github.com/liebstoeckel/liebstoeckel-app/commit/2124565c069920744d370e01a1b55bbc2ca93f8e))
* **dev-server:** demote @liebstoeckel/cli to a peerDependency ([fc7fc76](https://github.com/liebstoeckel/liebstoeckel-app/commit/fc7fc76a50d1a10ebc72e44b0b74a694be4679a4))
* **dev-server:** paper-plane send icon ([b3a6e4a](https://github.com/liebstoeckel/liebstoeckel-app/commit/b3a6e4aa92f1002deaf445b90f0dd41866f91988))
* **dev-server:** resolve namespace slide imports; (internal ticket) done ([92b7ba1](https://github.com/liebstoeckel/liebstoeckel-app/commit/92b7ba13bd10aa9c9ea4040ac19c22948744354a))
* **dev-server:** seal created files at reply, refuse symlink escapes, keep a failed revert retryable ([5d396b0](https://github.com/liebstoeckel/liebstoeckel-app/commit/5d396b04a3b4500761cd8a1a1836961877eedf3b))
* **dev-server:** sidebar overlay mode clips to the shell and leaves the frame column alone ([c025daa](https://github.com/liebstoeckel/liebstoeckel-app/commit/c025daa5ef0147fa18b72317fc38316e92f88078))


### Miscellaneous Chores

* force release 0.3.1 (supersede broken 0.3.0 closure) ([87f1142](https://github.com/liebstoeckel/liebstoeckel-app/commit/87f1142a44d814ab86f2112a2e9c8dcd705fb57c))


### Dependencies

* The following workspace dependencies were updated
  * peerDependencies
    * @liebstoeckel/cli bumped to 0.3.11
