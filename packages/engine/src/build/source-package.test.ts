import { test, expect, describe, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendToTar, normalizeTarModes, collectDeckTarball, embedSource, extractSource, ejectSource, lockfileRegistries, INLINED_ENTRY } from "./source-package";

// A minimal deck dir with a `files` allowlist (so pack is deterministic and ignore-clean).
function makeDeck(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "srcpkg-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fixture-deck", version: "1.0.0", files: ["index.html", "slides"] }),
  );
  writeFileSync(join(dir, "index.html"), "<!doctype html>");
  mkdirSync(join(dir, "slides"));
  writeFileSync(join(dir, "slides", "01.tsx"), "export default () => null\n");
  for (const [rel, content] of Object.entries(extra)) {
    const p = join(dir, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const cleanups: string[] = [];
const track = (d: string) => (cleanups.push(d), d);
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

describe("collectDeckTarball", () => {
  test("packs allowlisted source, repacks zstd, lists deck-relative paths", async () => {
    const dir = track(makeDeck());
    const { gzip, zstd, files } = await collectDeckTarball(dir);
    expect(files).toEqual(expect.arrayContaining(["package.json", "index.html", "slides/01.tsx"]));
    expect(gzip.length).toBeGreaterThan(0);
    expect(zstd.length).toBeGreaterThan(0);
    // zstd payload round-trips to the same tar the gzip carries
    // The same entries as pack's own tar, with the file modes normalized.
    expect(sameBytes(Bun.zstdDecompressSync(zstd), normalizeTarModes(Bun.gunzipSync(gzip)))).toBe(true);
  });

  test("the build's own output is never packed, whatever files says", async () => {
    const dir = track(makeDeck({ "dist/deck.html": "<!doctype html>an earlier build", "out/x.html": "built elsewhere" }));
    // No allowlist at all (a deck the hosted service started before it wrote one) and one that names dist.
    for (const files of [undefined, ["index.html", "slides", "dist", "out"]]) {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture-deck", version: "1.0.0", ...(files ? { files } : {}) }));
      const got = await collectDeckTarball(dir, { outdir: "out" });
      expect(got.files.filter((f) => f.startsWith("dist/") || f.startsWith("out/"))).toEqual([]);
      expect(got.files).toContain("slides/01.tsx");
      // The installable .tgz says the same as the embed.
      expect(sameBytes(Bun.zstdDecompressSync(got.zstd).subarray(0, 512), Bun.gunzipSync(got.gzip).subarray(0, 512))).toBe(true);
    }
  });

  test("deterministic across runs (pack's fixed mtime + deterministic zstd)", async () => {
    const dir = track(makeDeck());
    const a = await collectDeckTarball(dir);
    const b = await collectDeckTarball(dir);
    expect(sameBytes(a.zstd, b.zstd)).toBe(true);
  });

  test("the .env allowlist keeps a stray secret out by construction", async () => {
    // .env is NOT in `files`, so pack never ships it → no gate violation, no leak.
    const dir = track(makeDeck({ ".env": "TOKEN=sk-live-abcdefghijklmnopqrstuvwxyz" }));
    const { files } = await collectDeckTarball(dir);
    expect(files).not.toContain(".env");
  });

  test("fail-closed gate: a secret in an allowlisted file aborts (overridable)", async () => {
    const dir = track(makeDeck());
    // sneak a private key into an allowlisted slide
    writeFileSync(join(dir, "slides", "02.tsx"), "// -----BEGIN OPENSSH PRIVATE KEY-----\n");
    await expect(collectDeckTarball(dir)).rejects.toThrow(/likely secrets/);
    // explicit override lets it through
    const { files } = await collectDeckTarball(dir, { allowSecret: true });
    expect(files).toContain("slides/02.tsx");
  });
});

describe("eject extras (lockfile and .gitignore)", () => {
  // A minimal text lockfile (pack parses it, so it has to be a valid one).
  const lock = `{\n  "lockfileVersion": 1,\n  "workspaces": { "": { "name": "fixture-deck" } },\n  "packages": {\n    "react": ["react@19.2.0", "", {}, "sha512-abc"],\n  },\n}\n`;

  test("bun.lock and .gitignore ride in the embedded source, the .tgz stays pack's own", async () => {
    const dir = track(makeDeck({ "bun.lock": lock, ".gitignore": "node_modules/\n" }));
    const { gzip, zstd, files } = await collectDeckTarball(dir);
    expect(files).toEqual(expect.arrayContaining(["bun.lock", ".gitignore"]));
    const html = embedSource("<!doctype html><body></body></html>", zstd);
    const out = track(mkdtempSync(join(tmpdir(), "ejected-")));
    rmSync(out, { recursive: true, force: true });
    const written = await ejectSource(html, out);
    expect(written).toEqual(expect.arrayContaining(["bun.lock", ".gitignore", "slides/01.tsx"]));
    expect(readFileSync(join(out, "bun.lock"), "utf8")).toBe(lock);
    expect(readFileSync(join(out, ".gitignore"), "utf8")).toBe("node_modules/\n");
    // the npm-compatible tarball is untouched
    const tgzNames = new TextDecoder().decode(Bun.gunzipSync(gzip));
    expect(tgzNames).not.toContain("package/bun.lock");
  });

  test("still deterministic with the extras", async () => {
    const dir = track(makeDeck({ "bun.lock": lock, ".gitignore": "dist/\n" }));
    const a = await collectDeckTarball(dir);
    const b = await collectDeckTarball(dir);
    expect(sameBytes(a.zstd, b.zstd)).toBe(true);
  });

  test("a lockfile with a password in a URL is refused like any secret", async () => {
    const dir = track(makeDeck({ "bun.lock": lock.replace('"react@19.2.0", ""', '"react@19.2.0", "https://me:hunter2@npm.example.com/react.tgz"') }));
    await expect(collectDeckTarball(dir)).rejects.toThrow(/bun.lock \(a URL with a password in it\)/);
  });

  test("lockfileRegistries names hosts other than npm's", () => {
    expect(lockfileRegistries(`"a": ["a@1", "https://registry.npmjs.org/a/-/a-1.tgz"], "b": ["b@1", "http://verdaccio.local:4873/b.tgz"]`)).toEqual([
      "verdaccio.local:4873",
    ]);
  });

  test("appendToTar keeps the existing entries byte for byte", () => {
    const base = new Uint8Array(2048);
    const extra = appendToTar(base, [{ name: "package/x", body: new TextEncoder().encode("x") }]);
    // an empty archive gets one entry (header + one block) and the closing blocks
    expect(extra.length).toBe(512 + 512 + 1024);
    expect(new TextDecoder().decode(extra.subarray(0, 9))).toBe("package/x");
  });

  test("warns about a plugins/ directory the files allowlist leaves out", async () => {
    const dir = track(makeDeck({ "plugins/mood.tsx": "export default null\n" }));
    const warn = console.warn;
    const seen: string[] = [];
    console.warn = (m: string) => void seen.push(String(m));
    try {
      await collectDeckTarball(dir);
    } finally {
      console.warn = warn;
    }
    expect(seen.some((m) => m.includes("plugins/ is not in the deck"))).toBe(true);
  });
});

describe("embed / extract / eject round-trip", () => {
  test("embedSource is inert and recoverable; eject restores the source tree", async () => {
    const dir = track(makeDeck());
    const { zstd } = await collectDeckTarball(dir);
    const html = embedSource("<!doctype html><body><div>deck</div></body></html>", zstd);
    // recoverable
    expect(extractSource(html)).not.toBeNull();

    const out = track(mkdtempSync(join(tmpdir(), "ejected-")));
    rmSync(out, { recursive: true, force: true }); // eject into a fresh path
    const written = await ejectSource(html, out);
    expect(written).toEqual(expect.arrayContaining(["package.json", "index.html", "slides/01.tsx"]));
    expect(existsSync(join(out, "slides", "01.tsx"))).toBe(true);
    expect(readFileSync(join(out, "slides", "01.tsx"), "utf8")).toContain("export default");
  });

  test("eject errors clearly when the HTML carries no source package", async () => {
    const out = track(mkdtempSync(join(tmpdir(), "ejected-")));
    await expect(ejectSource("<!doctype html><body></body></html>", out)).rejects.toThrow(
      /no embedded source package/,
    );
  });

  test("extractSource is null for plain HTML", () => {
    expect(extractSource("<html><body>nothing</body></html>")).toBeNull();
  });
});

describe("each image once: eject takes it back from the page", () => {
  /** A deck whose page carries `assets/photo.webp` as a data URL, like a build writes it. */
  async function built(extra: Record<string, string> = {}) {
    const photo = new Uint8Array(6000).map((_, i) => (i * 37 + 11) & 0xff);
    const dir = track(makeDeck(extra));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture-deck", version: "1.0.0", files: ["index.html", "slides", "assets"] }));
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "photo.webp"), photo);
    writeFileSync(join(dir, "assets", "tiny.png"), new Uint8Array(40).fill(7));
    const page = `<!doctype html><body><script>const a="data:image/webp;base64,${Buffer.from(photo).toString("base64")}"</script></body></html>`;
    const pkg = await collectDeckTarball(dir, { html: page });
    return { photo, dir, pkg, html: embedSource(page, pkg.zstd), page };
  }

  test("a file the page holds as a data URL is left out of the source and ejected byte for byte", async () => {
    const { photo, pkg, html, dir } = await built();
    expect(pkg.inlined).toEqual(["assets/photo.webp"]);
    const without = await collectDeckTarball(dir);
    expect(without.inlined).toBeUndefined();
    expect(pkg.zstd.length).toBeLessThan(without.zstd.length);
    const tar = Buffer.from(Bun.zstdDecompressSync(pkg.zstd));
    expect(tar.includes(Buffer.from(photo.subarray(0, 512)))).toBe(false);
    expect(tar.includes(Buffer.from(INLINED_ENTRY))).toBe(true);
    const out = track(mkdtempSync(join(tmpdir(), "ejected-")));
    rmSync(out, { recursive: true, force: true });
    const written = await ejectSource(html, out);
    expect(written).toEqual(expect.arrayContaining(["assets/photo.webp", "assets/tiny.png", "slides/01.tsx"]));
    expect(written).not.toContain(INLINED_ENTRY);
    expect(sameBytes(new Uint8Array(readFileSync(join(out, "assets", "photo.webp"))), photo)).toBe(true);
    expect(existsSync(join(out, INLINED_ENTRY))).toBe(false);
  });

  test("a page that no longer holds the picture fails the eject, naming it", async () => {
    const { html, photo } = await built();
    const edited = html.replace(Buffer.from(photo).toString("base64"), "AAAA");
    const out = track(mkdtempSync(join(tmpdir(), "ejected-")));
    rmSync(out, { recursive: true, force: true });
    await expect(ejectSource(edited, out)).rejects.toThrow(/assets\/photo\.webp/);
  });

  test("a list naming a path outside the deck, or a file the package holds, is refused", async () => {
    const { page, pkg } = await built();
    const tar = Bun.zstdDecompressSync(pkg.zstd);
    for (const path of ["../escape.webp", "/abs.webp", "slides/01.tsx"]) {
      const list = new TextEncoder().encode(JSON.stringify({ v: 1, files: [{ path, sha256: "0".repeat(64), size: 1 }] }));
      // Swap the list for a forged one (the tar's last entry).
      const names = new TextDecoder().decode(tar);
      expect(names.includes(INLINED_ENTRY)).toBe(true);
      const forged = appendToTar(tar.subarray(0, tar.length), [{ name: INLINED_ENTRY, body: list }]);
      const html = embedSource(page, new Uint8Array(Bun.zstdCompressSync(forged)));
      const out = track(mkdtempSync(join(tmpdir(), "ejected-")));
      rmSync(out, { recursive: true, force: true });
      await expect(ejectSource(html, out)).rejects.toThrow(/unsafe path/);
    }
  });
});

describe("normalizeTarModes", () => {
  test("every entry gets mode 0664 with a valid checksum, whatever the disk said", () => {
    const enc = new TextEncoder();
    const a = appendToTar(new Uint8Array(1024), [{ name: "package/a.txt", body: enc.encode("hi") }]);
    // Pretend the file came from Windows: mode 0666, checksum recomputed for it.
    const win = new Uint8Array(a);
    win.set(enc.encode("000666 \0"), 100);
    const norm = normalizeTarModes(win);
    expect(new TextDecoder().decode(norm.subarray(100, 107))).toBe("000664 ");
    expect(norm).toEqual(normalizeTarModes(a));
    expect(normalizeTarModes(a)).toEqual(a);
  });
});
