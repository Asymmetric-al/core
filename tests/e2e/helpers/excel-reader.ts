import { registerHooks } from "node:module";

import * as reader from "../../../packages/lib/import/xlsx";

const PLACE = "people-import-excel-reader";

const loaded = `data:text/javascript,export const { readWorkbookInParts, readWorkbookSheets } = globalThis[Symbol.for("${PLACE}")];`;

const SERVER_ONLY = [
  "/packages/lib/xlsx/index.ts",
  "/packages/api/src/projection/index.ts",
];

const DOWNLOADS = new Map([
  ["./row-download", "downloadSchema, streamFileRows"],
  ["./results-download", "resultsSchema, streamResults"],
]);

export function serveExcelReader() {
  Object.defineProperty(globalThis, Symbol.for(PLACE), {
    configurable: true,
    value: reader,
  });

  const hooks = registerHooks({
    resolve: (specifier, context, next) => {
      if (specifier === "@asym/lib/import/xlsx") {
        return { url: loaded, shortCircuit: true };
      }

      if (
        specifier === "server-only" &&
        SERVER_ONLY.some((path) => context.parentURL?.endsWith(path))
      ) {
        return next("next/dist/compiled/server-only/empty.js", context);
      }

      const names = DOWNLOADS.get(specifier);

      if (
        names !== undefined &&
        context.parentURL?.endsWith("/imports-migration/import-commands.ts")
      ) {
        const downloadModule = `data:text/javascript,import { createRequire } from "node:module";
export const { ${names} } = createRequire(${JSON.stringify(context.parentURL)})("${specifier}.ts");`;

        return { url: downloadModule, shortCircuit: true };
      }

      return next(specifier, context);
    },
  });

  return () => {
    hooks.deregister();
  };
}
