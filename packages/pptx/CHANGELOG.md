# Changelog

## [0.5.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/pptx-v0.1.0...pptx-v0.5.0) (2026-12-15)

### Features

* **First release.** Reads and writes PowerPoint files (Office Open XML) for liebstoeckel decks,
  and is what `liebstoeckel export --format pptx` and `liebstoeckel import` run on.
  `writePptx` turns a deck folder into an editable `.pptx`; `readPptx` reads one into a deck
  model; the subpaths `/read`, `/spec`, `/walk` and `/cli` expose the reader, the deck model,
  the walk of slides drawn by code and the commands. See
  [the package reference](https://docs.liebstoeckel.app/reference/pptx/).
* Export: the brand as master and theme, layouts with named placeholders, lists, columns,
  tables, charts, pictures with their cut, the free layer, per-slide backdrops, steps as
  on-click builds, fade and push transitions; slides drawn by their own code become native
  text, shapes and pictures, checked against the deck by a self-check that falls back to a
  picture where a slide would not come out close enough.
* Import: foreign files keep their layouts, backgrounds, masters (as the backdrop), charts,
  tables, text and colours; the file's fonts get open look-alikes; elements the deck
  cannot express (SmartArt and the like) are carried as they are and go out again on export.
  A file exported from a deck comes back as changes to its slide files.

### Bug Fixes

Hardening before the first release, from a review of hostile and unusual files:

* A shape that links to another slide (an action button, an agenda entry) no longer crashes the
  import; the link is kept and points at that slide on the next export, or is left out when the
  deck no longer has it.
* Carried parts that reach each other are walked once, so a reference cycle in a file cannot
  recurse without end.
* A slide, layout or master with more than 10,000 shapes is refused with `invalid_pptx`, and a
  file within the size limits reads in bounded time.
* An import into an existing deck removes before it writes, so an MDX slide that comes back as
  TSX keeps the carried parts its new file needs; `--dry` lists exactly the files it would add,
  change and remove.
* An import never writes a picture over a different file of the same name in the deck.


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/build bumped to 0.5.0
    * @liebstoeckel/components bumped to 0.5.0
    * @liebstoeckel/dev-server bumped to 0.5.0
    * @liebstoeckel/theme bumped to 0.5.0
