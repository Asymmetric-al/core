import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { sampleOrganization } from "./sample-organization";
import type { SampleOrganization } from "./sample-organization";

export interface Story {
  title: string;
  expected: object;
  run: (db: Client, sample: SampleOrganization) => Promise<object>;
  fault: string;
  plant: (db: Client) => Promise<void>;
  expectedWithFault: object;
}

export function tellStory(story: Story) {
  test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
    "requires the migrated database (fails, never skips)",
    () => {
      expect(ADMIN_URL).toBeTruthy();
    },
  );

  describe.skipIf(!ADMIN_URL)(`Story: ${story.title}`, () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("ends in the facts that were worked out by hand", () =>
      inTx(db, async () => {
        await expect(
          story.run(db, await sampleOrganization(db)),
        ).resolves.toEqual(story.expected);
      }));

    it(`ends in other facts when ${story.fault}`, () =>
      inTx(db, async () => {
        await story.plant(db);

        await expect(
          story.run(db, await sampleOrganization(db)),
        ).resolves.toMatchObject(story.expectedWithFault);
      }));
  });
}
