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
    resolve: (specifier, context, next) =>
      specifier === "@asym/lib/import/xlsx"
        ? { url: loaded, shortCircuit: true }
        : next(specifier, context),
  });

  return () => {
    hooks.deregister();
  };
}
