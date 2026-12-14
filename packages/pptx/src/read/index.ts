// The reader: one hardened way into a .pptx for the import and the bench alike.
export { readPptx, SHAPES_MAX, sizeMarks, TooManyShapes, type ReadReport, type ReadResult } from "./deck";
export { openPackage, PptxError, safeHref, XML_PART_MAX, type PackageReader, type Rel } from "./package";
export { ZIP_LIMITS, ZipError, type ZipLimits } from "../zip";
export { XmlError } from "../xml";
// The XML the package reader parses, for a reader of its own parts (the bench's view of a file).
export { attr, intAttr, kid, kids, textOf, type XmlEl } from "../xml";
