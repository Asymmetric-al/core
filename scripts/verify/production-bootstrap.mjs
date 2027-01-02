import assert from "node:assert/strict";

import { requireDisposableDatabase } from "../lib/environment-marker.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { isLoopbackDatabaseUrl } from "../lib/psql.mjs";
import {
  dataProblems,
  FIXTURE_ORGANIZATION,
  readOrganizations,
  rehearseFixtureRemoval,
} from "../release/lib/bootstrap-data.mjs";

export function verifyFixtureRemoval(databaseUrl) {
  if (!databaseUrl || !isLoopbackDatabaseUrl(databaseUrl)) {
    throw new Error("The bootstrap rehearsal requires a local database.");
  }

  requireDisposableDatabase({ databaseUrl, action: "rehearse the bootstrap" });

  const expectFixture = () =>
    assert.deepEqual(readOrganizations({ databaseUrl }), [
      FIXTURE_ORGANIZATION,
    ]);

  expectFixture();
  assert.deepEqual(dataProblems(rehearseFixtureRemoval({ databaseUrl })), []);
  expectFixture();

  for (const change of [
    "renamed_fund",
    "extra_data",
    "edited_description",
    "renamed_view",
    "edited_relationship",
  ]) {
    assert.throws(
      () => rehearseFixtureRemoval({ databaseUrl, change }),
      /unexpected candidate data/,
    );
    expectFixture();
  }
}

if (invokedDirectly(import.meta.url)) {
  verifyFixtureRemoval(process.env.DATABASE_URL);
  console.log(
    "Production bootstrap rehearsal passed. All trial changes rolled back.",
  );
}
