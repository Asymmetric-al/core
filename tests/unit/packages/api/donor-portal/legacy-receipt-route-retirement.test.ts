import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { GET as catchAllGET } from "../../../../../apps/donor/app/api/[...slug]/route";

const root = fileURLToPath(new URL("../../../../../", import.meta.url));

describe("WP8b-3 P8b: legacy plain-text donor receipt route retirement", () => {
  it("deletes the retired donor receipt route and handler module", () => {
    expect(
      existsSync(
        `${root}apps/donor/app/api/donor/receipts/[donationId]/route.ts`,
      ),
    ).toBe(false);
    expect(existsSync(`${root}packages/api/src/donor-portal/receipts.ts`)).toBe(
      false,
    );
  });

  it("keeps the stored receipt-file route mount", () => {
    expect(
      existsSync(
        `${root}apps/donor/app/api/donor/receipt-files/[postedGiftId]/route.ts`,
      ),
    ).toBe(true);
  });

  it("removes the ./donor-portal/receipts export from packages/api/package.json", () => {
    const pkg = z
      .object({ exports: z.looseObject({}) })
      .parse(
        JSON.parse(readFileSync(`${root}packages/api/package.json`, "utf-8")),
      );

    expect(pkg.exports).not.toHaveProperty("./donor-portal/receipts");
  });

  it("removes the retired /api/donor/receipts route row from docs/guides/architecture/runtime-map.md", () => {
    const runtimeMap = readFileSync(
      `${root}docs/guides/architecture/runtime-map.md`,
      "utf-8",
    );

    expect(runtimeMap).not.toContain("/api/donor/receipts/");
  });

  it("falls through to the donor API catch-all 404 handler", () => {
    const response = catchAllGET();
    expect(response.status).toBe(404);
  });
});
