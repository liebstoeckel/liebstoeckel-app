import { test, expect, describe } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as Y from "yjs";
import { pluginState, type ClientProps } from "@liebstoeckel/plugin-sdk";
import qa from "./client";
import { qaSchema, type QaState } from "./logic";

function clientProps(role: "presenter" | "viewer" = "viewer", audienceInputKeptDays?: number): ClientProps<QaState> {
  const doc = new Y.Doc();
  const state = pluginState(doc, "qa", qaSchema);
  return {
    doc,
    state,
    snapshot: state.snapshot(),
    role,
    live: true,
    participantId: "abcd1234",
    audienceInputKeptDays,
    theme: { viz: ["#fff"] } as unknown as ClientProps<QaState>["theme"],
    ui: {},
    props: { prompt: "Ask me anything" },
    instance: "",
  };
}

describe("qa client renders", () => {
  test("Slide shows the prompt + submit affordance", () => {
    const html = renderToStaticMarkup(<qa.client.Slide {...clientProps()} />);
    expect(html).toContain("Ask me anything");
    expect(html).toContain("Ask");
  });

  test("presenter console renders", () => {
    const Console = qa.client.presenter!.Console;
    const html = renderToStaticMarkup(<Console {...clientProps("presenter")} />);
    expect(html).toContain("Queue");
  });

  test("fallback shows offline preview with example questions", () => {
    const Fb = qa.client.fallback as (p: { snapshot: QaState; props: Record<string, unknown> }) => ReactElement;
    const html = renderToStaticMarkup(<Fb snapshot={qaSchema.default()} props={{}} />);
    expect(html).toContain("offline preview");
    expect(html).toContain("▲");
  });

  test("the ask box says questions may be saved only when the session keeps them", () => {
    const kept = renderToStaticMarkup(<qa.client.Slide {...clientProps("viewer", 365)} />);
    expect(kept).toContain("may be saved by the presenter&#x27;s organisation for up to a year");
    const Panel = qa.client.global!.Panel!;
    const panelHtml = renderToStaticMarkup(
      <Panel {...clientProps("viewer", 365)} panel={{ open: true, toggle: () => {}, close: () => {} }} />,
    );
    expect(panelHtml).toContain("qa-kept-hint");
    expect(renderToStaticMarkup(<qa.client.Slide {...clientProps("viewer")} />)).not.toContain("qa-kept-hint");
    expect(renderToStaticMarkup(<qa.client.Slide {...clientProps("viewer", 0)} />)).not.toContain("qa-kept-hint");
  });

  test("a refusal shows a plain message above the ask box, and nothing without one", () => {
    const refused = renderToStaticMarkup(<qa.client.Slide {...clientProps()} refusal={{ reason: "full", at: 1 }} />);
    expect(refused).toContain("didn&#x27;t reach the presenter: the session is full.");
    expect(refused.indexOf("refusal-note")).toBeLessThan(refused.indexOf("<input"));
    const busy = renderToStaticMarkup(<qa.client.Slide {...clientProps()} refusal={{ reason: "busy", at: 1 }} />);
    expect(busy).toContain("The live server is busy, try again in a moment.");
    expect(renderToStaticMarkup(<qa.client.Slide {...clientProps()} />)).not.toContain("reach the presenter");
  });
});

describe("qa: accessible names", () => {
  test("the ask box has a label, not only a placeholder", () => {
    const html = renderToStaticMarkup(<qa.client.Slide {...clientProps()} />);
    expect(html).toContain('aria-label="Your question"');
  });

  test("an upvote button names its question and says whether it is pressed", () => {
    const p = clientProps();
    p.state.recordSet("questions", "q1", { text: "Why Yjs?", author: "viewer-abcd", ts: 1 });
    p.state.recordSet("votes", "q1|abcd1234", true);
    const html = renderToStaticMarkup(<qa.client.Slide {...p} snapshot={p.state.snapshot()} />);
    expect(html).toContain('aria-label="Upvote: Why Yjs? (1)"');
    expect(html).toContain('aria-pressed="true"');
  });

  test("no question status before this tab sent a question", () => {
    expect(renderToStaticMarkup(<qa.client.Slide {...clientProps()} delivery="received" />)).not.toContain("qa-question-status");
  });
});
