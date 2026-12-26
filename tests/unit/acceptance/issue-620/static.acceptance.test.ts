import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const ROLLBACK =
  "supabase/migrations/rollback_20270357401000_al620_create_person.sql";

describe("#620 rollback of the command", () => {
  it("stops before its first DROP while the import entry exists", () => {
    const [before = ""] = readFileSync(ROLLBACK, "utf-8").split(/^DROP /m);

    expect(before).toMatch(
      /IF pg_catalog\.to_regprocedure\(\s*'public\.create_imported_person\(uuid, uuid, integer, uuid, jsonb, uuid\[\]\)'\) IS NOT NULL THEN\s*RAISE EXCEPTION/,
    );
  });
});
