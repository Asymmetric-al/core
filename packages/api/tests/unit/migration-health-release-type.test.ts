import { expectTypeOf, test } from "vitest";

import type { MigrationHealthDeps } from "../../src/health/migrations";

test("the release reader's declared return names the switch state the default reader reports", () => {
  expectTypeOf<ReturnType<MigrationHealthDeps["readRelease"]>>().toHaveProperty(
    "serveUnderPaths",
  );
});
