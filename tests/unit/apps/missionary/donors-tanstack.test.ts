import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

describe("missionary donors TanStack migration", () => {
  it("never reads partners by a live query, which would pass the server that hides anonymous gifts", () => {
    const source = readFileSync(
      new URL(
        "../../../../packages/database/hooks/missionary-donors.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(source).not.toMatch(/useLiveQuery/);
  });
});
