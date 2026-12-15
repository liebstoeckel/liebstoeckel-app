# Changelog

## [0.5.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/components-v0.3.4...components-v0.5.0) (2026-12-15)

### Breaking changes

* **`LAYOUT_PARTS` is removed** (it was deprecated). Read a layout's part names from
  `LAYOUT_SCHEMA` instead. Slides that use the layouts need no change.
* **A new minor.** A deck that lists `"@liebstoeckel/components": "^0.3.4"` does not reach 0.5
  with `bun update`; run `liebstoeckel update`, or write the new range by hand.

See [Upgrading to 0.5](https://docs.liebstoeckel.app/guides/upgrading-to-0-5/).

### Features

* **A free layer on every layout:** text boxes, pictures, shapes (block arrows, braces, words in
  shapes, turns), lines and arrows, tables and charts, placed freely, layered behind or in front
  of the content, showing step by step.
* **Pictures:** the `Image` component with a zoom and a focus; `ImageSlide` keeps its caption on
  the slide.
* **Tables** as free layer items.
* **Charts** from any registry chart as a free item, and any slide can become a chart slide.
* Layout slides take marks (bold, italic, colour) in their text props and a `parts` prop for
  what was changed by hand; a part placed freely can be put back.
* `StepsContext` and `useRevealSlots` are exported for components that step.
* A line separator breaks the line inside its paragraph; a chart frame sized by hand fits its
  chart.

### Bug Fixes

* Table lines no longer make rows taller, and cells anchor top to bottom both ways.

## [0.3.4](https://github.com/liebstoeckel/liebstoeckel-app/compare/components-v0.3.3...components-v0.3.4) (2026-08-31)


### Features

* **deck-spec,control-core:** brands, custom themes, and the full font catalog over MCP ([cb754f2](https://github.com/liebstoeckel/liebstoeckel-app/commit/cb754f23d98db10818c93610c19668b63c890af5))
* **deck-spec:** slide layout components + validated JSON spec pipeline ([2fdaf5c](https://github.com/liebstoeckel/liebstoeckel-app/commit/2fdaf5c17c0e0c4d0d7df0319a7d1555473f4f24))
* **engine,components:** deck-level backdrop slot; Atmosphere goes static and compositor-only ([63a9985](https://github.com/liebstoeckel/liebstoeckel-app/commit/63a99854fc37ba369a04cd9b5b3cace315dc9f38))
* **registry,components:** deterministic overflow hardening for charts and layouts ([57a4940](https://github.com/liebstoeckel/liebstoeckel-app/commit/57a49403885fefd91028ac8f994c6c86ba637b51))


### Bug Fixes

* **components:** BulletsSlide flows many short bullets into two columns ([8fa14c4](https://github.com/liebstoeckel/liebstoeckel-app/commit/8fa14c4b575936ab3b3674ca3f5a37128e393cac))

## [0.3.3](https://github.com/liebstoeckel/liebstoeckel-app/compare/components-v0.3.2...components-v0.3.3) (2026-06-09)


### Miscellaneous Chores

* **components:** Synchronize liebstoeckel versions

## [0.3.2](https://github.com/liebstoeckel/liebstoeckel-app/compare/components-v0.3.1...components-v0.3.2) (2026-06-07)


### Miscellaneous Chores

* **components:** Synchronize liebstoeckel versions

## [0.3.1](https://github.com/liebstoeckel/liebstoeckel-app/compare/components-v0.3.0...components-v0.3.1) (2026-06-07)


### ⚠ BREAKING CHANGES

* npm scope, CLI binary, env vars and runtime globals renamed.

### Features

* **cli:** scaffold real ^version deck deps; version framework 0.1.0 ((internal ADR)) ([ebf6b82](https://github.com/liebstoeckel/liebstoeckel-app/commit/ebf6b82acda1f8f274cd3dd42b822a1b88968e68))
* **code:** build-time Shiki highlighting + animated CodeMagic ([90a4b56](https://github.com/liebstoeckel/liebstoeckel-app/commit/90a4b56d39b0640caaec9bfb7799e600d958a0f3))
* **export:** PNG/PDF slide export — single slide, range, or whole deck ([430a687](https://github.com/liebstoeckel/liebstoeckel-app/commit/430a687704ba94910317e7d15ec78142f199903d))
* **featureset-3:** build-time thumbnails + secure public relay ([dd3feba](https://github.com/liebstoeckel/liebstoeckel-app/commit/dd3febadd8641f64657d5298b29ea5242f34bc64))


### Miscellaneous Chores

* force release 0.3.1 (supersede broken 0.3.0 closure) ([87f1142](https://github.com/liebstoeckel/liebstoeckel-app/commit/87f1142a44d814ab86f2112a2e9c8dcd705fb57c))


### Code Refactoring

* rename present-it → liebstoeckel ([1c1dba6](https://github.com/liebstoeckel/liebstoeckel-app/commit/1c1dba6e34502aff8df6bab2f1183ef40bc83a0b))

## [0.3.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/components-v0.2.0...components-v0.3.0) (2026-06-07)


### Miscellaneous Chores

* **components:** Synchronize liebstoeckel versions

## [0.2.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/components-v0.1.0...components-v0.2.0) (2026-06-02)


### ⚠ BREAKING CHANGES

* npm scope, CLI binary, env vars and runtime globals renamed.

### Features

* **cli:** scaffold real ^version deck deps; version framework 0.1.0 ((internal ADR)) ([ebf6b82](https://github.com/liebstoeckel/liebstoeckel-app/commit/ebf6b82acda1f8f274cd3dd42b822a1b88968e68))
* **code:** build-time Shiki highlighting + animated CodeMagic ([90a4b56](https://github.com/liebstoeckel/liebstoeckel-app/commit/90a4b56d39b0640caaec9bfb7799e600d958a0f3))
* **export:** PNG/PDF slide export — single slide, range, or whole deck ([430a687](https://github.com/liebstoeckel/liebstoeckel-app/commit/430a687704ba94910317e7d15ec78142f199903d))
* **featureset-3:** build-time thumbnails + secure public relay ([dd3feba](https://github.com/liebstoeckel/liebstoeckel-app/commit/dd3febadd8641f64657d5298b29ea5242f34bc64))


### Code Refactoring

* rename present-it → liebstoeckel ([1c1dba6](https://github.com/liebstoeckel/liebstoeckel-app/commit/1c1dba6e34502aff8df6bab2f1183ef40bc83a0b))
