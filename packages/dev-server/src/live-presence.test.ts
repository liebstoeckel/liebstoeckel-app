import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { LiveMirror } from "./live-mirror.ts";
import { FolderPresence, SLIDE_HOLD_MS } from "./live-presence.ts";
import { folderSlideMap } from "./slides.ts";
import { type SyncClient, applyTree, parseWorkers, setFile, slidesOfFiles, workerTitle } from "./sync.ts";

const dirs: string[] = [];
const stops: Array<() => void> = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const DECK: Record<string, string> = {
  "index.html": '<html><body><script type="module" src="./main.tsx"></script></body></html>',
  "main.tsx": [
    'import Title from "./slides/01-title.mdx";',
    'import Revenue from "./slides/02-revenue.tsx";',
    'import Costs from "./slides/03-costs.tsx";',
    "render(<Present slides={[Title, Revenue, Costs]} />);",
  ].join("\n"),
  "slides/01-title.mdx": "# Title\n",
  "slides/02-revenue.tsx": 'import data from "../data/revenue.json";\nexport default () => null;\n',
  "slides/03-costs.tsx": "export default () => null;\n",
  "data/revenue.json": "[1, 2]\n",
};

function deckDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "live-presence-"));
  dirs.push(dir);
  for (const [path, content] of Object.entries(DECK)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

function presence(opts: { runner?: { agent: true; name: string } | { agent: false }; slidesOf?: (p: string[]) => number[] } = {}) {
  const awareness = new Awareness(new Y.Doc());
  let now = 1_000_000;
  const p = new FolderPresence({
    awareness,
    label: "acme-q3",
    runner: opts.runner ?? { agent: true, name: "Claude Code" },
    slidesOf: opts.slidesOf ?? ((paths) => paths.map((x) => Number(x.match(/(\d+)/)?.[1] ?? -1) - 1).filter((n) => n >= 0)),
    now: () => now,
  });
  stops.push(() => {
    p.stop();
    awareness.destroy();
  });
  const worker = () => parseWorkers(awareness.getStates())[0];
  return { awareness, p, worker, advance: (ms: number) => (now += ms) };
}

describe("FolderPresence", () => {
  test("a local agent: whose it is, kind, folder, and no slide before a change", () => {
    const { p, worker, awareness } = presence();
    expect(awareness.getLocalState()).toEqual({});
    p.setUser({ id: "u1", name: "Leon" });
    const w = worker()!;
    expect(workerTitle(w)).toBe("Leon's Claude Code");
    expect([w.userId, w.kind, w.agent, w.where, w.label, w.slides]).toEqual(["u1", "agent", "Claude Code", "folder", "acme-q3", []]);
    // The plain person name stays where older pages and mirrors read it.
    expect((awareness.getLocalState() as { user: { name: string } }).user.name).toBe("Leon");
  });

  test("a person runs it", () => {
    const { p, worker } = presence({ runner: { agent: false } });
    p.setUser({ name: "Leon" });
    expect([worker()!.kind, worker()!.agent, worker()!.where]).toEqual(["person", null, "folder"]);
  });

  test("slides of the changed files, held for a minute after the last change, then none", () => {
    const { p, worker, advance } = presence();
    p.setUser({ id: "u1", name: "Leon" });
    p.changed("slides/05.mdx");
    expect(worker()!.slides).toEqual([4]);
    advance(30_000);
    p.changed("slides/02.mdx");
    expect(worker()!.slides).toEqual([1, 4]);
    advance(SLIDE_HOLD_MS - 30_000);
    p.refresh();
    expect(worker()!.slides).toEqual([1]);
    advance(30_000);
    p.refresh();
    expect(worker()!.slides).toEqual([]);
  });

  test("a change before the user is known shows once it is", () => {
    const { p, worker, awareness } = presence();
    p.changed("slides/03.mdx");
    expect(awareness.getLocalState()).toEqual({});
    p.setUser({ name: "Leon" });
    expect(worker()!.slides).toEqual([2]);
  });

  test("a deck that cannot be read shows no slide instead of failing", () => {
    const { p, worker } = presence({
      slidesOf: () => {
        throw new Error("half-written");
      },
    });
    p.setUser({ name: "Leon" });
    p.changed("main.tsx");
    expect(worker()!.slides).toEqual([]);
  });
});

test("the folder's slide map turns changed files into slides", () => {
  const dir = deckDir();
  const map = folderSlideMap(dir);
  expect(slidesOfFiles(map, ["slides/03-costs.tsx"])).toEqual([2]);
  expect(slidesOfFiles(map, ["data/revenue.json"])).toEqual([1]);
  expect(slidesOfFiles(map, ["main.tsx"])).toEqual([]);
});

test("the mirror reports local changes, not remote ones", () => {
  const dir = deckDir();
  const doc = new Y.Doc();
  applyTree(doc, DECK);
  const client = { doc, awareness: new Awareness(doc) } as unknown as SyncClient;
  const changed: string[] = [];
  const mirror = new LiveMirror({ dir, client, pollMs: 60_000, onLocalChange: (p) => changed.push(p) });
  stops.push(() => mirror.stop());
  mirror.start();
  expect(changed).toEqual([]);

  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
  setFile(remote, "slides/01-title.mdx", "# Remote title\n");
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)), "remote");
  expect(changed).toEqual([]);

  writeFileSync(join(dir, "slides/03-costs.tsx"), "export default () => 1;\n");
  mirror.poll();
  expect(changed).toEqual(["slides/03-costs.tsx"]);
});
