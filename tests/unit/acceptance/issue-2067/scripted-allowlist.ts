/**
 * Shared `node:fs` / `node:fs/promises` mock factories that serve scripted
 * text for docs/ops/document-cutover/allowlist.json, so a suite can run the
 * command against a populated allowlist without writing one to the repo.
 * Same contract as ./allowlist-schema.acceptance.test.ts: the command reads
 * the allowlist through node:fs during each run.
 *
 *   vi.mock("node:fs", async (importOriginal) =>
 *     (await import("./scripted-allowlist")).mockFs(await importOriginal()),
 *   );
 *   vi.mock("node:fs/promises", async (importOriginal) =>
 *     (await import("./scripted-allowlist")).mockFsPromises(await importOriginal()),
 *   );
 *
 * This module must not import node:fs itself.
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 */

export const scriptedAllowlist = {
  suffix: "docs/ops/document-cutover/allowlist.json",
  text: null as string | null,
};

function isScripted(target: unknown): boolean {
  if (scriptedAllowlist.text === null) {
    return false;
  }

  const value = target instanceof URL ? target.pathname : String(target ?? "");

  return value.replaceAll("\\", "/").endsWith(scriptedAllowlist.suffix);
}

function encodeAs(
  text: string,
  options:
    | BufferEncoding
    | { encoding?: BufferEncoding | null }
    | null
    | undefined,
): string | Buffer {
  const encoding = typeof options === "string" ? options : options?.encoding;

  return encoding ? text : Buffer.from(text, "utf-8");
}

export function mockFs(actual: typeof import("node:fs")) {
  const existsSync = actual.existsSync;
  const readFileSync = actual.readFileSync;

  const wrapped = {
    ...actual,
    existsSync: (target: Parameters<typeof actual.existsSync>[0]) =>
      isScripted(target) || existsSync(target),
    readFileSync: (
      target: Parameters<typeof actual.readFileSync>[0],
      options: Parameters<typeof actual.readFileSync>[1],
    ) =>
      isScripted(target)
        ? encodeAs(scriptedAllowlist.text as string, options)
        : readFileSync(target, options),
  };

  return { ...wrapped, default: wrapped };
}

export function mockFsPromises(actual: typeof import("node:fs/promises")) {
  const readFile = actual.readFile;

  const wrapped = {
    ...actual,
    readFile: async (
      target: Parameters<typeof actual.readFile>[0],
      options: Parameters<typeof actual.readFile>[1],
    ) =>
      isScripted(target)
        ? encodeAs(scriptedAllowlist.text as string, options)
        : await readFile(target, options),
  };

  return { ...wrapped, default: wrapped };
}
