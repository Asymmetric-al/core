import { describe, expect, it } from "vitest";

import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  loadFundPublicNames,
  loadWorkerPublicNames,
  loadWorkerReceiptNames,
} from "../../../../../packages/api/src/admin/contribution-operations/worker-public-names";
import {
  serializeSupportReportExport,
  supportReportRecordType,
} from "../../../../../packages/api/src/admin/support-hub/report-export-projection";
import { toPublicProjection } from "../../../../../packages/api/src/projection/index";
import { receiptFileLineName } from "../../../../../packages/api/src/receipt-files/template";
import { policies } from "../projection/fixtures";
import { strictReadFetch } from "./organization-funds-fixture";

const TENANT = "10000000-0000-4000-8000-000000000001";
const OTHER_TENANT = "10000000-0000-4000-8000-000000000002";
const id = (n: number) => `20000000-0000-4000-8000-00000000000${n}`;
const partyId = (n: number) => `30000000-0000-4000-8000-00000000000${n}`;

const PEOPLE = [
  { level: "standard", hidden: false, name: "Open Olive" },
  { level: "sensitive", hidden: false, name: "Open Sage" },
  { level: "restricted", hidden: false, name: "Cedar" },
  { level: "high_risk", hidden: false, name: null },
  { level: "standard", hidden: true, name: "Quiet Quinn" },
  { level: null, hidden: false, name: "Birch" },
  { level: "standard", hidden: null, name: "Unset Una" },
  { level: "standard", hidden: false, name: "Other Oak", tenant: OTHER_TENANT },
];

const IDS = PEOPLE.map((_, index) => id(index + 1));

function client() {
  return createFakeSupabaseClient(
    strictReadFetch({
      missionaries: PEOPLE.map((person, index) => ({
        id: id(index + 1),
        tenant_id: person.tenant ?? TENANT,
        party_id: partyId(index + 1),
        worker_public_name: person.name,
      })),
      parties: PEOPLE.map((person, index) => ({
        id: partyId(index + 1),
        tenant_id: person.tenant ?? TENANT,
        security_level: person.level,
        do_not_publish: person.hidden,
      })),
    }),
  );
}

describe("names that leave on receipts and funds", () => {
  it("names only workers who may be published, in this tenant", async () => {
    const name = await loadWorkerReceiptNames(client(), TENANT, IDS);

    expect(IDS.map(name)).toEqual([
      "Open Olive",
      "Open Sage",
      "Cedar",
      "Project",
      "Project",
      "Birch",
      "Project",
      "Project",
    ]);
  });

  it("hides a worker's fund name for a protected, unknown or unpublished worker", async () => {
    const funds = IDS.map((missionaryId) => ({
      id: missionaryId,
      name: "Real Name Support",
      systemPurpose: null,
      missionaryId,
    }));

    const supabase = client();
    const names = await loadWorkerPublicNames(supabase, TENANT, IDS);

    const shown = await loadFundPublicNames(
      supabase,
      TENANT,
      [
        ...funds,
        {
          id: "general",
          name: "General Fund",
          systemPurpose: null,
          missionaryId: null,
        },
      ],
      names,
    );

    expect([...shown.values()]).toEqual([
      "Real Name Support",
      "Real Name Support",
      "Cedar",
      "Project",
      "Project",
      "Birch",
      "Project",
      "Project",
      "General Fund",
    ]);
  });

  it("prints the fallback on a receipt line with no worker name", () => {
    expect(
      receiptFileLineName({
        kind: "worker",
        name: null,
        amount_cents: 100,
        restriction_class: null,
        line_number: 1,
      }),
    ).toBe("Project");
  });
});

describe("exports and payloads", () => {
  const secrets = {
    legal_name: "Jane Doe",
    real_country: "Placeholder Country",
    precise_location: "Placeholder Place",
    real_photo_ref: "real-photo",
  };

  it.each(["csv", "json"] as const)(
    "keeps locked-room fields out of a Support Hub %s even if policy admits them",
    (format) => {
      const fields = ["key", "label", "value", "secondary"];

      const report = {
        slice: "volume" as const,
        generatedAt: "2026-06-01T12:00:00.000Z",
        unit: "count" as const,
        total: 1,
        buckets: [
          {
            key: "k",
            label: "l",
            value: 1,
            secondary: null,
            revision: "1",
            ...secrets,
          },
        ],
      };

      const { body, columns } = serializeSupportReportExport(
        report,
        {
          tenantId: TENANT,
          userId: id(1),
          assignmentId: id(2),
          revision: "1",
          membershipRole: "staff",
          staffRole: "development",
          isTenantAdmin: false,
        },
        policies(
          "mission_control",
          supportReportRecordType,
          [...fields, ...Object.keys(secrets)].map((fieldKey) => ({
            fieldKey,
          })),
        ),
        format,
        [...fields, ...Object.keys(secrets)],
      );

      expect(columns).toEqual(fields);
      expect(body).not.toMatch(/Jane|Placeholder|real-photo|legal_name/);
    },
  );

  it("serializes a webhook payload without the locked room", () => {
    const body = JSON.stringify({
      event: "worker.updated",
      worker: toPublicProjection({
        ...secrets,
        security_level: "high_risk",
        do_not_publish: false,
        public_alias: "Cedar",
        photo: "approved-photo",
        country: "Public Country",
      }),
    });

    expect(JSON.parse(body)).toEqual({
      event: "worker.updated",
      worker: {
        publishable: true,
        reachCeiling: "link_only",
        name: "Cedar",
      },
    });
  });
});
