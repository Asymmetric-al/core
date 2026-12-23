import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const donorsDir = new URL(
  "../../../../apps/missionary/app/donors/",
  import.meta.url,
);

describe("missionary Partners page module shape", () => {
  it("does not wait for the sign-in context, so Instant Navigation can show the page at once", () => {
    const page = readFileSync(new URL("page.tsx", donorsDir), "utf-8");

    expect(page).not.toMatch(/\bawait\b/);
    expect(page).not.toMatch(/getAuthContext/);
    expect(page).not.toMatch(/export const instant = false/);
  });

  it("keeps Gift Anonymity by refusing live queries, and keeps the compiler on, across the Partners surface", () => {
    const donorFiles = readdirSync(donorsDir).filter((name) =>
      /\.tsx?$/.test(name),
    );

    expect(donorFiles).toContain("use-donors-page-view.tsx");

    for (const name of donorFiles) {
      const source = readFileSync(new URL(name, donorsDir), "utf-8");
      expect(source, name).not.toMatch(/useLiveQuery/);
      expect(source, name).not.toContain('"use no memo"');
    }
  });
});
