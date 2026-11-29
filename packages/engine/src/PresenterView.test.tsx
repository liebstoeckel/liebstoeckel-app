import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PresenterView } from "./PresenterView.tsx";

// The notes panel of the presenter view, for the slide on screen (the first one,
// since nothing has moved the deck yet).
function notesPanel(html: string): string {
  const m = html.match(/<div class="presenter-notes[^"]*">([\s\S]*?)<\/div><\/aside>/);
  if (!m) throw new Error("no notes panel in the presenter view");
  return m[1]!;
}

const Plain = () => <p>a slide</p>;

describe("the presenter view's notes panel", () => {
  test("a slide without notes reads a plain sentence in the muted style", () => {
    const panel = notesPanel(renderToStaticMarkup(<PresenterView slides={[Plain, Plain]} />));
    expect(panel).toBe('<span class="text-muted">No notes for this slide.</span>');
  });

  test("a slide with notes shows them and not the placeholder", () => {
    const html = renderToStaticMarkup(<PresenterView slides={[{ default: Plain, notes: "Pause here for questions." }, Plain]} />);
    const panel = notesPanel(html);
    expect(panel).toContain("Pause here for questions.");
    expect(panel).not.toContain("No notes for this slide.");
  });

  test("notes written as a plain string keep their line breaks; notes as elements keep their own layout", () => {
    const text = renderToStaticMarkup(<PresenterView slides={[{ default: Plain, notes: "First this.\nThen that." }, Plain]} />);
    expect(text).toMatch(/<div class="presenter-notes[^"]*whitespace-pre-line[^"]*">First this.\nThen that.<\/div>/);
    const jsx = renderToStaticMarkup(<PresenterView slides={[{ default: Plain, notes: <p>Hi</p> }, Plain]} />);
    expect(jsx).not.toContain("whitespace-pre-line");
  });
});
