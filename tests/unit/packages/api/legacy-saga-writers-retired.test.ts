import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf-8");

describe("donation route methods", () => {
  it("the package and app expose only GET for /api/donations", async () => {
    const donations = await import("../../../../packages/api/src/donations");
    expect(Object.keys(donations).sort()).toEqual(["GET"]);
    expect(read("apps/donor/app/api/donations/route.ts").trim()).toBe(
      'export { GET } from "@asym/api/donations";',
    );
  });
});
