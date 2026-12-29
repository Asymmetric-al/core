import { registerHooks } from "node:module";

import * as reader from "../../../packages/lib/import/xlsx";

const PLACE = "people-import-excel-reader";

const loaded = `data:text/javascript,export const { readWorkbookInParts, readWorkbookSheets } = globalThis[Symbol.for("${PLACE}")];`;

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
        context.parentURL?.endsWith("/packages/lib/xlsx/index.ts")
      ) {
        return next("next/dist/compiled/server-only/empty.js", context);
      }

      if (
        specifier === "./row-download" &&
        context.parentURL?.endsWith("/imports-migration/import-commands.ts")
      ) {
        const downloadModule = `data:text/javascript,import { createRequire } from "node:module";
export const { downloadSchema, streamFileRows } = createRequire(${JSON.stringify(context.parentURL)})("./row-download.ts");`;

        return { url: downloadModule, shortCircuit: true };
      }

      return next(specifier, context);
    },
  });

  return () => {
    hooks.deregister();
  };
}
