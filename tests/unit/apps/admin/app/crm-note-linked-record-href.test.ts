import { describe, expect, it } from "vitest";

import { crmNoteLinkedRecordHref } from "../../../../../apps/admin/app/(app)/crm/notes/columns";

import type { CrmNoteRow } from "@asym/database/types";

const USUAL = "3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d";
const TO_THE_RECORD = "/crm?donor=3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d";

function note(
  linkedRecordId: string | null,
  linkedRecordType: string | null = "donor_profile",
): CrmNoteRow {
  return {
    id: "note-01",
    tenantId: "tenant-1",
    title: "Follow-up note",
    body: "Body.",
    bodyPreview: "Body.",
    authorName: "Joel Ramirez",
    linkedRecordId,
    linkedRecordLabel: "Margaret Okonkwo-Hale",
    linkedRecordType,
    visibility: "standard",
    source: "local",
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-02T12:00:00.000Z",
  };
}

describe("the link from a CRM note to the record it is written on", () => {
  it.each([
    ["as it is usually written", "3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d"],
    ["in upper case", "3F2A9C1E-7B4D-4E8A-9C6F-0D1E2A3B4C5D"],
    ["in mixed case", "3f2A9c1E-7b4D-4e8A-9c6F-0d1E2a3B4c5D"],
    ["in braces", "{3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d}"],
    ["without hyphens", "3f2a9c1e7b4d4e8a9c6f0d1e2a3b4c5d"],
    [
      "in braces, in upper case and without hyphens",
      "{3F2A9C1E7B4D4E8A9C6F0D1E2A3B4C5D}",
    ],
    ["with some of its hyphens", "3f2a9c1e7b4d-4e8a-9c6f0d1e2a3b4c5d"],
    [
      "with a hyphen after every four digits",
      "3f2a-9c1e-7b4d-4e8a-9c6f-0d1e-2a3b-4c5d",
    ],
  ])(
    "opens the record by the usual spelling of an ID stored %s",
    (_spelling, stored) => {
      expect(crmNoteLinkedRecordHref(note(stored))).toBe(TO_THE_RECORD);
      expect(crmNoteLinkedRecordHref(note(stored, "organization"))).toBe(
        TO_THE_RECORD,
      );
    },
  );

  it.each([
    ["donor-9", "/crm?donor=donor-9"],
    ["Ada & Co/7", "/crm?donor=Ada%20%26%20Co%2F7"],
    [`{${USUAL}`, `/crm?donor=%7B${USUAL}`],
    [`${USUAL}}`, `/crm?donor=${USUAL}%7D`],
    [`{{${USUAL}}}`, `/crm?donor=%7B%7B${USUAL}%7D%7D`],
    [` ${USUAL}`, `/crm?donor=%20${USUAL}`],
    [`${USUAL}\n`, `/crm?donor=${USUAL}%0A`],
    [`-${USUAL}`, `/crm?donor=-${USUAL}`],
    [
      "3f2a9c1-e7b4d-4e8a-9c6f-0d1e2a3b4c5d",
      "/crm?donor=3f2a9c1-e7b4d-4e8a-9c6f-0d1e2a3b4c5d",
    ],
    [
      "3f2a9c1e--7b4d-4e8a-9c6f-0d1e2a3b4c5d",
      "/crm?donor=3f2a9c1e--7b4d-4e8a-9c6f-0d1e2a3b4c5d",
    ],
    [
      "3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5",
      "/crm?donor=3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5",
    ],
    [
      "3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d0",
      "/crm?donor=3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d0",
    ],
    [
      "3g2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d",
      "/crm?donor=3g2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d",
    ],
  ])(
    "keeps an ID that is not a UUID as it is stored: %j",
    (stored, toTheRecord) => {
      expect(crmNoteLinkedRecordHref(note(stored))).toBe(toTheRecord);
    },
  );

  it.each(["missionary_profile", "household", "", null])(
    "gives no link for a note of type %j, however its ID is spelled",
    (linkedRecordType) => {
      for (const stored of [
        USUAL,
        "{3F2A9C1E7B4D4E8A9C6F0D1E2A3B4C5D}",
        "donor-9",
      ]) {
        expect(
          crmNoteLinkedRecordHref(note(stored, linkedRecordType)),
        ).toBeNull();
      }
    },
  );

  it.each([null, ""])("gives no link for a note whose ID is %j", (stored) => {
    expect(crmNoteLinkedRecordHref(note(stored))).toBeNull();
    expect(crmNoteLinkedRecordHref(note(stored, "organization"))).toBeNull();
  });
});
