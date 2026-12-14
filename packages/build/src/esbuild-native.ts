// Native esbuild for the host: the package's JS API drives its platform binary as
// a child process. The core takes esbuild as a parameter, so a later host can pass
// esbuild-wasm instead with no other change.
import * as native from "esbuild";
import { ESBUILD_ROOT } from "./core/build.ts";
import type { Esbuild } from "./core/esbuild.ts";

export const esbuild: Esbuild = { build: native.build, transform: native.transform, version: native.version, root: ESBUILD_ROOT };
