import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve: (specifier, context, next) => {
    if (specifier === "server-only") {
      return next("next/dist/compiled/server-only/empty.js", context);
    }

    const [, shared] = /^@asym\/lib\/(.+)$/u.exec(specifier) ?? [];

    if (shared !== undefined) {
      return next(
        new URL(`../../../../packages/lib/${shared}/index.ts`, import.meta.url)
          .href,
        context,
      );
    }

    if (!/^\.\.?\/[a-z/-]+$/u.test(specifier)) {
      return next(specifier, context);
    }

    const file = fileURLToPath(
      new URL(`${specifier}.ts`, context.parentURL ?? import.meta.url),
    );

    return next(
      existsSync(file) ? `${specifier}.ts` : `${specifier}/index.ts`,
      context,
    );
  },
});

export const { readWorkbookInParts, readWorkbookSheets } =
  await import("../../../../packages/lib/import/xlsx/index.ts");

export const { writeWorkbook } =
  await import("../../../../packages/lib/xlsx/index.ts");

export const { workbook } = await import("./harness.ts");
