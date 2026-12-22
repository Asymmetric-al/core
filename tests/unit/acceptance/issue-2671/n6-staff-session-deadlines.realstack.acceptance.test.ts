import { describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  isLoopbackDatabaseUrl,
  spawnPsql,
} from "../../../../scripts/lib/psql.mjs";

const CHECKS = "tests/integration/supabase/staff-session-deadlines.sql";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "the staff session check in the migrated database",
  () => {
    it("writes nothing with touch off, renews with touch on, and names the stored times plus the limits", () => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);

      const result = spawnPsql({
        cwd: undefined,
        input: undefined,
        databaseUrl: ADMIN_URL,
        args: ["-q", "-X", "-v", "ON_ERROR_STOP=1", "-f", CHECKS],
      });

      expect(result.status, result.stderr?.toString()).toBe(0);
    });
  },
);
