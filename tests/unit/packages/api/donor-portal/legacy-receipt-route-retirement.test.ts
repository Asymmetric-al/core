import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../../", import.meta.url));

describe("donor receipt routes", () => {
  it("keeps the stored receipt-file route mount", () => {
    expect(
      existsSync(
        `${root}apps/donor/app/api/donor/receipt-files/[postedGiftId]/route.ts`,
      ),
    ).toBe(true);
  });
});
