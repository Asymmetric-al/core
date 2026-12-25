import { registerHooks } from "node:module";

registerHooks({
  resolve: (specifier, context, next) => {
    if (specifier === "server-only") {
      return next("next/dist/compiled/server-only/empty.js", context);
    }

    return next(
      /^\.\.?\/[a-z]+$/u.test(specifier) ? `${specifier}.ts` : specifier,
      context,
    );
  },
});

export const { writeWorkbook } =
  await import("../../../../packages/lib/xlsx/index.ts");
