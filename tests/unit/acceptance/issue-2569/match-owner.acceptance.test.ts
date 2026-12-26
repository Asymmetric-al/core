import { randomUUID } from "node:crypto";

import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { ownerDoubles } from "../issue-2557/harness";
import { describeMatchOwnerContract } from "./match-owner-contract";
import { directory } from "./people";

describeMatchOwnerContract(
  "#2569 the double of the matching owner",
  async () => {
    const doubles = ownerDoubles();
    const known = directory(doubles);
    const tenantId = identifier(randomUUID());
    const acting = { tenantId, personId: identifier(randomUUID()) };
    const stranger = { tenantId, personId: identifier(randomUUID()) };

    doubles.answers.link = (id, viewerId) =>
      viewerId === stranger.personId
        ? { sight: "hidden" }
        : { sight: "seen", path: `/duplicates/${id}` };

    return await Promise.resolve({
      owner: doubles.owners,
      acting,
      stranger,
      importId: randomUUID(),
      add: async ({ first, email }) =>
        await Promise.resolve(known.add(first, email)),
      merge: async (personId, survivorId) => {
        await Promise.resolve();
        known.merge(personId, survivorId);
      },
      erase: async (personId) => {
        await Promise.resolve();
        known.erase(personId);
      },
      protect: async (personId) => {
        await Promise.resolve();
        doubles.answers.staff = (id) => id === personId;
      },
      end: async () => {
        await Promise.resolve();
      },
    });
  },
);
