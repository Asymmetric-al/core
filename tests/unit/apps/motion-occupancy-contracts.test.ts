import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Occupancy contracts for transform-only motion (PR #1867).
 *
 * Height/width tweens are banned. Presence still has to hand layout space
 * safely: popLayout / reserved slots / flex layout — not leftover comments
 * or default-sync AnimatePresence that keeps exiting nodes in flow.
 */

const REPO_ROOT = nodePath.join(import.meta.dirname, "..", "..", "..");

function readRepo(...parts: string[]): string {
  return readFileSync(nodePath.join(REPO_ROOT, ...parts), "utf-8");
}

function matchPair(
  source: string,
  openIndex: number,
  open: string,
  close: string,
): number {
  let depth = 0;

  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];

    if (char === open) {
      depth += 1;
    } else if (char === close) {
      depth -= 1;

      if (depth === 0) {
        return index;
      }
    }
  }

  throw new Error(`unbalanced ${open}${close}`);
}

function extractFunction(source: string, name: string): string {
  const fnStart = source.indexOf(`function ${name}`);
  const constStart = source.indexOf(`const ${name} =`);
  const start = fnStart === -1 ? constStart : fnStart;
  expect(start, `missing function ${name}`).toBeGreaterThan(-1);

  let bodyStart: number;

  if (fnStart === -1) {
    const arrow = source.indexOf("=>", start);
    bodyStart = source.indexOf("{", arrow);
  } else {
    const parenStart = source.indexOf("(", start);
    const parenEnd = matchPair(source, parenStart, "(", ")");
    bodyStart = source.indexOf("{", parenEnd);
  }

  const bodyEnd = matchPair(source, bodyStart, "{", "}");

  return source.slice(start, bodyEnd + 1);
}

describe("sibling strip exits", () => {
  // Admin Feed is motion-free (like the rest of Mission Control): its
  // compose media strip mounts and unmounts at once, so there is no exit to
  // hold space.
  it.each([["org-updates", "page-client.tsx"]])(
    "keeps admin Feed strips free of exit animation (%s)",
    (...file) => {
      const source = readRepo("apps", "admin", "app", "(app)", "feed", ...file);
      expect(source).not.toMatch(/from ["']motion\/react["']/);
      expect(source).not.toContain("AnimatePresence");
    },
  );

  it.each([
    {
      name: "worker-feed compose media strip",
      parts: [
        "apps",
        "missionary",
        "app",
        "feed",
        "worker-feed-page-client.tsx",
      ] as const,
    },
  ])("keeps the $name free of exit animation", ({ parts }) => {
    const source = readRepo(...parts);
    expect(source).not.toMatch(/from ["']motion\/react["']/);
    expect(source).not.toContain("AnimatePresence");
  });
});

describe("reserved form-error line", () => {
  const source = readRepo(
    "apps",
    "missionary",
    "app",
    "profile",
    "profile-primitives.tsx",
  );

  const field = extractFunction(source, "FormField");

  it("keeps a reserved error line and adds no extra error motion", () => {
    expect(field).toContain("<LabeledField");
    expect(field).toContain("error={error}");

    const sharedField = readRepo(
      "packages",
      "ui",
      "components",
      "primitives",
      "labeled-field.tsx",
    );

    expect(sharedField).toMatch(/\bmin-h-4\b/);
    const errorBranch = sharedField.slice(sharedField.indexOf("{error"));
    expect(errorBranch).not.toMatch(/\by:\s*-4\b/);
    expect(errorBranch).not.toMatch(
      /<(?:motion\.)p\b[^>]*\b(?:initial|animate|exit)=/,
    );
  });
});
