import { z } from "zod";

const diagnosticSchema = z.object({
  code: z.string(),
  filename: z.string(),
  url: z.string().nullish(),
});

export function diagnosticRule(diagnostic: unknown): string {
  const { code, filename, url } = diagnosticSchema.parse(diagnostic);

  const names =
    /^https:\/\/oxc\.rs\/docs\/guide\/usage\/linter\/rules\/([\w-]+)\/([\w-]+)\.html$/.exec(
      url ?? "",
    ) ?? /^([\w-]+)\(([\w-]+)\)$/.exec(code);

  if (!names?.[1] || !names[2]) {
    throw new Error(`Unclassified Oxlint rule: ${code}`);
  }

  const file = filename.replaceAll("\\", "/").replace(/^\.\//, "");

  if (!file || /^(?:\/|[a-z]:|\.\.(?:\/|$))/i.test(file)) {
    throw new Error(`Expected repository-relative path: ${file}`);
  }

  return `${names[1].replaceAll("_", "-")}/${names[2]}`;
}
