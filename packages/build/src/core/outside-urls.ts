// Pictures and other files a deck loads from the network: `<img src="https://...">`,
// a markdown image with an outside URL, CSS `url(https://...)`. A built deck is one
// file that works offline; an outside URL breaks that, and every time the deck is
// opened the other server learns who is watching and when. The build names each one
// as a warning, with the file and line, so the author can download the file and
// import it instead. Pure: no Bun or Node API.

/** The stable code of the warning, for tools that read `build --check --json`. */
export const OUTSIDE_URL = "outside_url";

export interface OutsideUrl {
  url: string;
  /** 1-based */
  line: number;
  /** 1-based */
  column: number;
}

const PATTERNS: Array<{ re: RegExp; files: RegExp }> = [
  // <img src="https://..."> and <Image src={"https://..."}> in markup, JSX and MDX.
  { re: /<(?:img|Image)\b[^>]*?\bsrc\s*=\s*\{?\s*["'`]((?:https?:)?\/\/[^"'`\s]+)/gi, files: /\.(html?|[cm]?[jt]sx?|mdx?)$/i },
  // ![alt](https://...) in Markdown and MDX.
  { re: /!\[[^\]\n]*\]\(\s*<?((?:https?:)?\/\/[^\s)>]+)/g, files: /\.mdx?$/i },
  // url(https://...) in a stylesheet or an inline style; an @import is a stylesheet, not a file.
  { re: /(?<!@import\s*)\burl\(\s*["']?((?:https?:)?\/\/[^"')\s]+)/gi, files: /\.(css|html?|[cm]?[jt]sx?|mdx?)$/i },
];

/** Every outside URL a deck file loads, in order. `path` decides which patterns apply. */
export function outsideUrls(path: string, text: string): OutsideUrl[] {
  const found: Array<OutsideUrl & { at: number }> = [];
  for (const { re, files } of PATTERNS) {
    if (!files.test(path)) continue;
    for (const m of text.matchAll(re)) {
      const at = m.index + m[0].length - m[1]!.length;
      if (found.some((f) => f.at === at)) continue;
      const before = text.slice(0, at);
      const line = before.split("\n").length;
      found.push({ url: m[1]!, at, line, column: at - before.lastIndexOf("\n") });
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ at: _, ...u }) => u);
}

/** The warning for one outside URL. */
export function outsideUrlMessage(url: string): string {
  return `loads ${url} from the network: the deck then needs a connection to show it, and that server sees who opens the deck. Download the file into assets/ and import it (for a picture: liebstoeckel image add <file>).`;
}
