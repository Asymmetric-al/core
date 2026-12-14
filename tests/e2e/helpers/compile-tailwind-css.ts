import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import tailwindPostcss from "@tailwindcss/postcss";
import { z } from "zod";

type PostcssPlugin = ReturnType<typeof tailwindPostcss>;

type PostcssProcessor = {
  process: (
    css: string,
    options?: { from?: string },
  ) => Promise<{ css: string }>;
};

type PostcssFn = (plugins: PostcssPlugin[]) => PostcssProcessor;

const postcssSchema = z.custom<PostcssFn>(
  (value) => Object.prototype.toString.call(value) === "[object Function]",
);

const rootRequire = createRequire(path.join(process.cwd(), "package.json"));

const postcss = postcssSchema.parse(
  createRequire(rootRequire.resolve("@tailwindcss/postcss"))("postcss"),
);

export async function compileTailwindCss(
  stylesheetPath: string,
  options?: { base?: string; optimize?: boolean; source?: string },
): Promise<string> {
  const source = options?.source ?? (await readFile(stylesheetPath, "utf-8"));

  const result = await postcss([
    tailwindPostcss({
      base: options?.base ?? process.cwd(),
      optimize: options?.optimize ?? false,
    }),
  ]).process(source, { from: stylesheetPath });

  return result.css;
}
