// The reader: one hardened way into a .pptx for the import and the bench alike.
export { readPptx, sizeMarks, type ReadReport, type ReadResult } from "./deck";
export { openPackage, PptxError, safeHref, XML_PART_MAX, type PackageReader, type Rel } from "./package";
export { ZIP_LIMITS, ZipError, type ZipLimits } from "../zip";
export { XmlError } from "../xml";
