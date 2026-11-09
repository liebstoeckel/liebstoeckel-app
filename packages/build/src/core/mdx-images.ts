// Markdown images as imports. `![Loaves](./assets/loaves.webp)` in an MDX slide would
// compile to `<img src="./assets/loaves.webp">`, a string: the dev server happens to
// serve it, but the single file has no folder beside it and shows a broken image. So
// a relative markdown image becomes an import of the file plus an `<img>` with the URL
// the import gives, exactly what an author writes by hand:
//
//   import __lst_image0 from "./assets/loaves.webp";
//   <img src={__lst_image0} alt="Loaves" />
//
// Only relative paths to an image file are rewritten. Outside URLs (`https:`, `data:`),
// absolute paths and anything that is not an image stay as written, so a markdown
// image can never load a module or a file of another kind. Pure: runs in the browser
// core as in the CLI.

interface MdNode {
  type: string;
  url?: string;
  alt?: string | null;
  title?: string | null;
  children?: MdNode[];
  [key: string]: unknown;
}

/** The extensions a markdown image may import: the image formats the build inlines. */
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|svg)$/i;

/** The import specifier for a markdown image's URL, or null when it stays as written. */
export function imageImportPath(url: string): string | null {
  const raw = url.trim();
  // A scheme (https:, data:, blob:), a protocol-relative or absolute path, a query or a fragment.
  if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("/") || raw.startsWith("\\") || /[?#]/.test(raw)) return null;
  let path: string;
  try {
    path = decodeURI(raw);
  } catch {
    return null;
  }
  if (!IMAGE_EXT.test(path) || path.includes("\0") || path.includes("\\")) return null;
  return path.startsWith("./") || path.startsWith("../") ? path : `./${path}`;
}

const identifier = (name: string) => ({ type: "Identifier", name });

/** The ESM node for `import <name> from "<path>"`. */
function importNode(name: string, path: string): MdNode {
  return {
    type: "mdxjsEsm",
    value: `import ${name} from ${JSON.stringify(path)};`,
    data: {
      estree: {
        type: "Program",
        sourceType: "module",
        body: [
          {
            type: "ImportDeclaration",
            specifiers: [{ type: "ImportDefaultSpecifier", local: identifier(name) }],
            source: { type: "Literal", value: path, raw: JSON.stringify(path) },
            attributes: [],
          },
        ],
      },
    },
  };
}

/** `<img src={name} alt="..." title="...">` as an MDX JSX node. */
function imgNode(name: string, image: MdNode): MdNode {
  const attributes: MdNode[] = [
    {
      type: "mdxJsxAttribute",
      name: "src",
      value: {
        type: "mdxJsxAttributeValueExpression",
        value: name,
        data: { estree: { type: "Program", sourceType: "module", body: [{ type: "ExpressionStatement", expression: identifier(name) }] } },
      },
    },
    { type: "mdxJsxAttribute", name: "alt", value: image.alt ?? "" },
  ];
  if (image.title) attributes.push({ type: "mdxJsxAttribute", name: "title", value: image.title });
  return { type: "mdxJsxTextElement", name: "img", attributes, children: [], position: image.position };
}

/** The remark step: every relative markdown image becomes an import and an `<img>`. */
export function remarkImageImports() {
  return (tree: MdNode) => {
    const imports: MdNode[] = [];
    const walk = (node: MdNode) => {
      const kids = node.children;
      if (!kids) return;
      for (let i = 0; i < kids.length; i++) {
        const kid = kids[i]!;
        if (kid.type === "image" && typeof kid.url === "string") {
          const path = imageImportPath(kid.url);
          if (path) {
            const name = `__lst_image${imports.length}`;
            imports.push(importNode(name, path));
            kids[i] = imgNode(name, kid);
          }
          continue;
        }
        walk(kid);
      }
    };
    walk(tree);
    if (imports.length && tree.children) tree.children.unshift(...imports);
  };
}
