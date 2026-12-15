# Changelog

## [0.5.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/build-v0.4.1...build-v0.5.0) (2026-12-15)

### Features

* **Pictures:** `Image` and Markdown images in decks, and `@liebstoeckel/build/image`, which
  prepares a picture for a deck the way `image add` does; a picture replaced under the same
  name shows at once.
* `buildDeckWith` builds a deck in memory with some files read as other text, and a stamped
  page in memory; MDX files report their text spans. Hand editing and the PowerPoint commands
  build on these.
* The dev core as a browser entry, with stylesheets in a lane of their own, and a slide map for
  hosts.
* `liebstoeckel dev` keeps the selected part on its file and current stylesheets and problems
  after every edit.

### Bug Fixes

* The dev core with esbuild-wasm works on a Windows host (it was given `C:\` as its working
  directory, which the wasm build refuses).
* Built decks that use `import.meta.hot` keep their line numbers.
* A removed module's importers name the missing import.
* A dependency prebuild can leave named specifiers to another import map.


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.5.0
    * @liebstoeckel/plugin-sdk bumped to 0.5.0

## [0.4.1](https://github.com/liebstoeckel/liebstoeckel-app/compare/build-v0.4.0...build-v0.4.1) (2026-10-25)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.4.1

## 0.4.0 (2026-10-22)


### Features

* build and serve every deck with one esbuild build core ([ada3471](https://github.com/liebstoeckel/liebstoeckel-app/commit/ada34711663dc02d985daa46e1a1913872cab7bd))


### Bug Fixes

* build decks on Windows, to the same bytes as on Linux ([0c70d99](https://github.com/liebstoeckel/liebstoeckel-app/commit/0c70d99298dea70c7c780e9fa65873c1f3b8ccac))
* problems found testing the 0.4.0 release candidate ([fd5f138](https://github.com/liebstoeckel/liebstoeckel-app/commit/fd5f1385ba0f3039a01d2d3f77672f1fee15fe79))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/engine bumped to 0.4.0
    * @liebstoeckel/plugin-sdk bumped to 0.4.0
