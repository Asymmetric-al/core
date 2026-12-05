import { describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  isLoopbackDatabaseUrl,
  spawnPsql,
} from "../../../../scripts/lib/psql.mjs";

const GRID = "tests/integration/supabase/staff-session-markings.sql";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "readers of the staff session in the migrated database",
  () => {
    it("answer by the session's state, acting as staff and as a donor", () => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
      const result = spawnPsql({
        databaseUrl: ADMIN_URL,
        args: ["-q", "-X", "-v", "ON_ERROR_STOP=1", "-f", GRID],
      });
      expect(result.status, result.stderr?.toString()).toBe(0);
    });
  },
);
