import { randomUUID } from "node:crypto";

import type { PersonValue } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { ownerDoubles, PEOPLE_FIELDS } from "../issue-2557/harness";
import { describeMatchOwnerContract } from "./match-owner-contract";
import { directory } from "./people";

const FIELDS = new Set(["first_name", "last_name", "email", "phone"]);

const valueIn = (values: readonly PersonValue[], wanted: string) =>
  values.find(({ field }) => field === wanted)?.value;

describeMatchOwnerContract(
  "#2569 the double of the matching owner",
  async () => {
    const doubles = ownerDoubles();
    const known = directory(doubles);
    const tenantId = identifier(randomUUID());
    const mailboxes = new Map<string, string>();
    const archived = new Set<string>();
    const acting = { tenantId, personId: identifier(randomUUID()) };
    const stranger = { tenantId, personId: identifier(randomUUID()) };

    doubles.offer(
      PEOPLE_FIELDS.map((field) => ({
        ...field,
        required: field.key === "first_name",
      })),
    );
    doubles.answers.link = (id, viewerId) =>
      viewerId === stranger.personId
        ? { sight: "hidden" }
        : { sight: "seen", path: `/duplicates/${id}` };

    doubles.answers.validate = ({
      values,
      record,
      restores,
      separateFrom = [],
    }) => {
      const phone = valueIn(values, "phone");

      if (record !== undefined) {
        return {
          outcome: "accepted",
          changes:
            phone === undefined ||
            (archived.has(record.id) && restores !== true)
              ? []
              : [{ field: "phone", kept: false, result: phone }],
        };
      }

      const holder = mailboxes.get(valueIn(values, "email") ?? "");
      const isLeftOut = holder !== undefined && separateFrom.includes(holder);

      const fields = [
        ...values.flatMap(({ field }) => (FIELDS.has(field) ? [] : [field])),
        ...(holder !== undefined && !isLeftOut ? ["email"] : []),
        ...(valueIn(values, "first_name") === undefined &&
        valueIn(values, "last_name") === undefined
          ? ["first_name", "last_name"]
          : []),
      ];

      return fields.length === 0
        ? {
            outcome: "accepted",
            changes: [],
            ...(isLeftOut && { leftOut: ["email"] }),
          }
        : { outcome: "refused", fields };
    };

    return await Promise.resolve({
      owner: doubles.owners,
      acting,
      stranger,
      importId: randomUUID(),
      add: async ({ first, email }) => {
        const id = known.add(first, email);
        mailboxes.set(email, id);

        return await Promise.resolve(id);
      },
      archive: async (personId) => {
        await Promise.resolve();
        archived.add(personId);
      },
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
