import { describe, expect, test } from "bun:test";
import { inferFormat, PPTX_UNUSED_FLAGS, pptxFlagError } from "./cli";
import { CliError } from "./output";

describe("export's format", () => {
  test("an explicit --format wins, else -o's extension, else PNG", () => {
    expect(inferFormat("pptx", "x.pdf")).toBe("pptx");
    expect(inferFormat("PDF", undefined)).toBe("pdf");
    expect(inferFormat(undefined, "talk.pptx")).toBe("pptx");
    expect(inferFormat(undefined, "talk.PDF")).toBe("pdf");
    expect(inferFormat(undefined, "frames")).toBe("png");
    expect(inferFormat(undefined, undefined)).toBe("png");
  });
  test("an unknown format is a usage error", () => {
    const e = (() => {
      try {
        inferFormat("gif", undefined);
      } catch (err) {
        return err;
      }
    })();
    expect(e).toBeInstanceOf(CliError);
    expect(e).toMatchObject({ code: "usage", exit: 2 });
  });
});

describe("options a PPTX has no use for", () => {
  test("each is a usage error naming the flag", () => {
    for (const f of PPTX_UNUSED_FLAGS) {
      const e = pptxFlagError({ [f]: f === "raster" ? true : "1" });
      expect(e).toMatchObject({ code: "usage", exit: 2 });
      expect(e!.message).toContain(`--${f}`);
    }
  });
  test("absent or false options pass, and --slides is honoured", () => {
    expect(pptxFlagError({ raster: false, slides: "1-3", out: "x.pptx" })).toBeNull();
  });
});
