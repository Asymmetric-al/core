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

import { isString } from "../../helpers/workflow-values";

interface AllowlistFixture {
  suffix: string;
  text: string | null;
}

export const scriptedAllowlist: AllowlistFixture = {
  suffix: "docs/ops/document-cutover/allowlist.json",
  text: null,
};

function allowlistContents(
  target:
    | Parameters<typeof import("node:fs").readFileSync>[0]
    | Parameters<typeof import("node:fs/promises").readFile>[0],
): string | null {
  if (scriptedAllowlist.text === null) {
    return null;
  }

  if (
    !isString(target) &&
    !Buffer.isBuffer(target) &&
    !(target instanceof URL)
  ) {
    return null;
  }

  const value = target instanceof URL ? target.pathname : target.toString();

  return value.replaceAll("\\", "/").endsWith(scriptedAllowlist.suffix)
    ? scriptedAllowlist.text
    : null;
}

function encodeAs(
  text: string,
  options:
    | BufferEncoding
    | { encoding?: BufferEncoding | null }
    | null
    | undefined,
): string | Buffer {
  const encoding = isString(options) ? options : options?.encoding;

  return encoding ? text : Buffer.from(text, "utf-8");
}

export function mockFs(actual: typeof import("node:fs")) {
  const existsSync = actual.existsSync;
  const readFileSync = actual.readFileSync;

  const wrapped = {
    ...actual,
    existsSync: (target: Parameters<typeof actual.existsSync>[0]) =>
      allowlistContents(target) !== null || existsSync(target),
    readFileSync: (
      target: Parameters<typeof actual.readFileSync>[0],
      options: Parameters<typeof actual.readFileSync>[1],
    ) => {
      const contents = allowlistContents(target);

      return contents === null
        ? readFileSync(target, options)
        : encodeAs(contents, options);
    },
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
    ) => {
      const contents = allowlistContents(target);

      return contents === null
        ? await readFile(target, options)
        : encodeAs(contents, options);
    },
  };

  return { ...wrapped, default: wrapped };
}
