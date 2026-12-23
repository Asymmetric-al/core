import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vitest";

test.each(["admin", "donor", "missionary"])(
  "the %s app hears Back before its router does, from the entry that runs before hydration",
  (app) => {
    const source = readFileSync(
      path.join(process.cwd(), "apps", app, "instrumentation-client.ts"),
      "utf-8",
    );

    expect(source).toMatch(/^hearTraversalsFirst\(\);$/m);
  },
);
