# @liebstoeckel/pptx

> `.pptx` files in and out for liebstoeckel decks: the deck model both directions share, its ids, a hardened reader and a writer of its own.

Part of [liebstoeckel](https://liebstoeckel.app), a code-first presentation framework. You write decks in MDX and TSX and build them into a single self-contained HTML file with no server or runtime dependencies. The same file works offline, and when you host it the deck runs a live session between the presenter and the audience. Built on Bun, React 19, Motion, and Tailwind v4.

> **Status: experimental, pre-1.0.** liebstoeckel is an evolving experiment, not yet production-ready. Before 1.0, breaking changes can land in any release without a major-version bump, so pin an exact version if you depend on it.

The files it writes are Office Open XML presentations (ECMA-376), the format PowerPoint and other presentation programs open. What maps between a deck and such a file (the layouts as placeholders, the free layer, the inline marks, charts, the brand as a theme, notes, hidden slides and sections) comes back exactly. A slide drawn by its own code (a component, Motion, MDX) leaves as what the browser draws, its words as text boxes and its boxes as shapes, with every chart and anything the format cannot hold as a picture of that element alone; its words edited in the file go back into its code where they are plain text there. What does not map is carried along as a picture plus what it was made of, and comes back unchanged when nobody touched it.

## Install

```sh
bun add @liebstoeckel/pptx
```

## Usage

```ts
import { writePptx, type DeckModel } from "@liebstoeckel/pptx";
import { readPptx } from "@liebstoeckel/pptx/read";

const { bytes } = writePptx(deck); // deck: DeckModel
const { deck: back, report } = readPptx(bytes);
```

- **`@liebstoeckel/pptx`**: the `DeckModel` (positions in EMU, colours as brand tones), the id rules, and `writePptx`, which writes a file from XML of its own (no template from another program).
- **`@liebstoeckel/pptx/read`**: `readPptx`, the one way into a file. It holds a zip to limits while inflating (entries, size per part, total, ratio), refuses document type declarations, macros and ActiveX and a slide, layout or master of more than 10,000 shapes (`TooManyShapes`), never follows an outside relationship nor carries the presentation's structure along with an element (a slide link stays a link to that slide), normalises part names, and keeps only `http`, `https` and `mailto` links.
- **`@liebstoeckel/pptx/cli`**: the export and the import as `liebstoeckel export --format pptx` and `liebstoeckel import` run them. `exportPptx` turns a deck folder into a file; `planImport` turns a file into the files of a new deck, or into the changes to the deck it was exported from (piece by piece, refusing when both sides changed the same piece), and `applyPlan` writes them under the deck folder. Elements a deck cannot express are kept as XML under `.liebstoeckel/pptx/`, drawn by DeckCraft's `deckcraft-cli` when it is on the PATH, and put back by the next export.
- **`@liebstoeckel/pptx/walk`**: how a slide drawn by its own code is read from the browser and written as text boxes, shapes and pictures (the capture, its plan, the rules and the self-check against the slide's own render), for tools that measure or check it. The export uses it through `exportPptx`; it never launches a browser itself, the caller hands it a renderer.
- **`@liebstoeckel/pptx/spec`**: the writers of deck sources, a slide from a layout's props (`renderSlide`, `renderDeck`) and the free layer's items as a literal (`layerLiteral`), every value written as a JSON literal.

Ids ride along four ways (shape names, slide names, slide tags and a manifest part), so a slide or an item keeps its id through edits in another program; when they disagree, tags win over names and names over the manifest, and a copy is new.

PowerPoint is a trademark of Microsoft Corporation. This package is not affiliated with or endorsed by Microsoft.

## Links

- [Homepage](https://liebstoeckel.app)
- [Source and issues](https://github.com/liebstoeckel/liebstoeckel-app)
