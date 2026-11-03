import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { renderToStaticMarkup } from "react-dom/server";
import { useLiveDeck, type DeckController } from "./live/deckIndex.ts";
import { useDeckSync } from "./useDeckSync.ts";
import { firstShown, lastShown, normalizeSlides, shownNeighbor, skippedSlides } from "./slides.ts";
import { OverviewSlide } from "./Deck.tsx";

// A slide written as `{ slide: X, skip: true }` stays in the deck (its index, the
// overview, a jump to it) but presenting steps over it, and the audience follows
// the presenter, so it never sees it unless the presenter goes there on purpose.
const A = () => <p>a</p>;
const B = () => <p>b</p>;
const C = () => <p>c</p>;
const Ns = { default: C, notes: "notes of c" };

describe("the skip form", () => {
  test("normalizes to the slide with skip set, modules and components alike", () => {
    const n = normalizeSlides([A, { slide: B, skip: true }, { slide: Ns, skip: true }, { slide: C }, Ns]);
    expect(n.map((s) => [s.Component, s.skip])).toEqual([[A, false], [B, true], [C, true], [C, false], [C, false]]);
    expect(n[2]!.notes).toBe("notes of c");
  });

  test("a deck whose every slide is skipped presents them all", () => {
    expect(skippedSlides([{ skip: true }, { skip: true }])).toEqual([false, false]);
    expect(skippedSlides([{ skip: true }, { skip: false }])).toEqual([true, false]);
  });

  test("neighbours, first and last pass skipped slides", () => {
    const sk = [true, false, true, true, false, true];
    expect(firstShown(sk)).toBe(1);
    expect(lastShown(sk)).toBe(4);
    expect(shownNeighbor(sk, 1, 1)).toBe(4);
    expect(shownNeighbor(sk, 4, -1)).toBe(1);
    expect(shownNeighbor(sk, 4, 1)).toBeNull();
    expect(shownNeighbor(sk, 1, -1)).toBeNull();
    // From a skipped slide reached by a jump, presenting goes on to the next shown one.
    expect(shownNeighbor(sk, 2, 1)).toBe(4);
  });
});

const SKIPPED = [false, true, false, true];

function live(doc: Y.Doc, canDrive = true): DeckController {
  let ctrl!: DeckController;
  function Probe() {
    ctrl = useLiveDeck(doc, SKIPPED.length, canDrive, SKIPPED);
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return ctrl;
}
const index = (doc: Y.Doc) => doc.getMap("deck").get("index");

describe("presenting a live deck with skipped slides", () => {
  test("next and prev step over them; past the last shown slide nothing moves", () => {
    const doc = new Y.Doc();
    const ctrl = live(doc);
    ctrl.next();
    expect(index(doc)).toBe(2);
    ctrl.next();
    expect(index(doc)).toBe(2);
    ctrl.prev();
    expect(index(doc)).toBe(0);
  });

  test("a jump still lands on a skipped slide, and the audience follows it", () => {
    const doc = new Y.Doc();
    const presenter = live(doc);
    presenter.setIndex(1);
    expect(live(doc, false).index).toBe(1);
    presenter.next();
    expect(live(doc, false).index).toBe(2);
  });

  test("the audience never lands on a skipped slide while the presenter steps through", () => {
    const doc = new Y.Doc();
    const presenter = live(doc);
    const seen = new Set<number>();
    for (let i = 0; i < 6; i++) {
      presenter.next();
      seen.add(live(doc, false).index);
    }
    expect([...seen].some((i) => SKIPPED[i])).toBe(false);
  });

  test("a session opens on the first shown slide", () => {
    let ctrl!: DeckController;
    function Probe() {
      ctrl = useLiveDeck(new Y.Doc(), 3, true, [true, false, false]);
      return null;
    }
    renderToStaticMarkup(<Probe />);
    expect(ctrl.index).toBe(1);
  });
});

describe("presenting a standalone deck with skipped slides", () => {
  test("opens on the first shown slide", () => {
    let idx = -1;
    function Probe() {
      idx = useDeckSync(3, [true, true, false]).index;
      return null;
    }
    renderToStaticMarkup(<Probe />);
    expect(idx).toBe(2);
  });
});

describe("the overview", () => {
  test("shows a skipped slide dimmed and says so", () => {
    const html = renderToStaticMarkup(<OverviewSlide slide={{ Component: B, skip: true }} index={1} skipped selected={false} current={false} onOpen={() => undefined} />);
    expect(html).toContain('aria-label="Slide 2, skipped when presenting"');
    expect(html).toContain("opacity-40");
    expect(html).toContain("Skipped");
    const shown = renderToStaticMarkup(<OverviewSlide slide={{ Component: A, skip: false }} index={0} skipped={false} selected current onOpen={() => undefined} />);
    expect(shown).not.toContain("Skipped");
  });
});
