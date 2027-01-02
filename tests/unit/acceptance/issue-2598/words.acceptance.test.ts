import { describe, expect, it } from "vitest";

import { waitingFor } from "../../../../packages/api/src/admin/imports-migration/import-words";

const ZONE = "America/New_York";

const running = {
  kind: null,
  started_at: "2026-12-03T22:00:00.000Z",
  started_by: "Dana Reyes",
};

const nobody = { kind: null, started_at: null, started_by: null };

describe("#2598 what a waiting import says about the job in front", () => {
  it.each([
    [
      "an import reversal that runs",
      { in_front: "import_reversal", ...running },
      "Waiting to start, after Dana Reyes's import reversal (started 3 December 2026, 5:00 PM Eastern Standard Time).",
    ],
    [
      "an import reversal whose person is withheld",
      { in_front: "import_reversal", ...running, started_by: null },
      "Waiting to start, after an import reversal.",
    ],
    [
      "an import reversal that waits too",
      { in_front: "import_reversal", ...nobody },
      "Waiting to start, after an import reversal.",
    ],
    [
      "a review of held rows",
      { in_front: "review", ...nobody },
      "Waiting for another job to finish.",
    ],
    [
      "an import that runs",
      { in_front: "import", ...running, kind: "people_import" },
      "Waiting to start, after Dana Reyes's People import (started 3 December 2026, 5:00 PM Eastern Standard Time).",
    ],
    [
      "an import whose person is withheld",
      {
        in_front: "import",
        ...running,
        kind: "people_import",
        started_by: null,
      },
      "Waiting to start, after another person's People import (started 3 December 2026, 5:00 PM Eastern Standard Time).",
    ],
    [
      "the first importer",
      { in_front: "first_importer", ...nobody },
      "Waiting to start, after another import.",
    ],
    [
      "an import that waits longer",
      { in_front: "older_job", ...nobody },
      "Waiting to start, after another import.",
    ],
  ] as const)("names %s", (_front, waitsFor, words) => {
    expect(waitingFor(waitsFor, ZONE)).toBe(words);
  });

  it("gives the start in the time zone of the ministry", () => {
    expect(
      waitingFor({ in_front: "import_reversal", ...running }, "Asia/Bangkok"),
    ).toBe(
      "Waiting to start, after Dana Reyes's import reversal (started 4 December 2026, 5:00 AM Indochina Time).",
    );
  });
});
