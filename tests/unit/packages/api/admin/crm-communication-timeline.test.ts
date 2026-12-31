import { z } from "zod";
import { describe, expect, it } from "vitest";

import { getAdminCrmDonorDetail } from "../../../../../packages/api/src/admin/crm/detail/service";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  communicationPolicyRows,
  staffAssignment,
} from "../../../../../packages/api/tests/fixtures/staff-person-communications";
import { crmPersonRecordDocument } from "./crm-person-record-document";

import type { JsonObject } from "@asym/database/types";

const DONOR = "donor-1";
const TENANT = "tenant-1";

const mail = (change: JsonObject = {}): JsonObject => ({
  kind: "receipt",
  channel: "email",
  occurred_at: "2026-12-20T15:00:00.123456+00:00",
  outcome: "delivered",
  stop_reason: null,
  complained: false,
  ...change,
});

type Answers = {
  messages?: JsonObject[];
  policies?: JsonObject[];
  activities?: JsonObject[];
  donations?: JsonObject[];
  readerFails?: boolean;
  policyFails?: boolean;
  donorId?: string;
};

function open({
  messages = [],
  policies = communicationPolicyRows(),
  activities = [],
  donations = [],
  readerFails = false,
  policyFails = false,
  donorId = DONOR,
}: Answers) {
  const asked: JsonObject[] = [];

  const sessionClient = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    switch (pathname.slice("/rest/v1/".length)) {
      case "rpc/staff_crm_person_record": {
        return Response.json(
          crmPersonRecordDocument(
            {
              donors: [{ id: DONOR, tenant_id: TENANT, name: "Ada Donor" }],
              donations,
            },
            await parsePostgrestJsonBody(init, z.json()),
          ),
        );
      }

      case "rpc/staff_person_communications": {
        asked.push(
          await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
        );

        return readerFails
          ? Response.json(
              { code: "57014", message: "canceled" },
              { status: 500 },
            )
          : Response.json(messages);
      }

      case "rpc/staff_donor_activities": {
        return Response.json(activities);
      }

      case "field_policies": {
        return policyFails
          ? Response.json(
              { code: "57014", message: "canceled" },
              { status: 500 },
            )
          : Response.json(policies);
      }

      case "donors": {
        return Response.json([{ party_id: "party-1" }]);
      }

      case "rpc/crm_party_rows": {
        return Response.json([
          {
            tenant_id: TENANT,
            party_id: "party-1",
            donor_id: DONOR,
            display_name: "Ada Donor",
            party_kind: "person",
            lifecycle_status: "active",
            has_login: false,
            org_type: null,
            email: null,
            phone: null,
            location: null,
            tags: [],
          },
        ]);
      }

      case "rpc/crm_duplicate_pairs": {
        return Response.json([]);
      }

      case "rpc/staff_receipt_delivery_states": {
        return Response.json([]);
      }

      default: {
        throw new Error(`Unexpected read ${pathname}`);
      }
    }
  });

  const detail = getAdminCrmDonorDetail({
    assignment: staffAssignment(TENANT),
    donorId,
    isTenantAdministrator: false,
    sessionClient,
    tenantId: TENANT,
  });

  return { asked, detail };
}

async function lines(messages: JsonObject[]) {
  const { timeline } = await open({ messages }).detail;

  return timeline.map((entry) => [entry.title, entry.description]);
}

describe("AL-561: recorded messages on the CRM person's timeline", () => {
  it("puts each message on the one timeline as its own kind of entry", async () => {
    const { asked, detail } = open({ messages: [mail()] });

    await expect(detail).resolves.toMatchObject({
      timeline: [
        {
          id: "communication:0",
          kind: "communication",
          occurredAt: "2026-12-20T15:00:00.123456+00:00",
          title: "Receipt",
          description: "Email · Delivered",
          amountCents: null,
          currencyCode: null,
          paymentStatus: null,
          source: "platform",
          visibility: "standard",
        },
      ],
      timelineCommunicationTruncated: false,
    });
    expect(asked).toEqual([{ p_donor_id: DONOR, p_limit: 51 }]);
  });

  it("titles the four kinds of mail", async () => {
    const messages = [
      "receipt",
      "updated_receipt",
      "correction_notice",
      "account_access",
    ].map((kind) => mail({ kind }));

    expect((await lines(messages)).map(([title]) => title)).toEqual([
      "Receipt",
      "Updated receipt",
      "Correction notice",
      "Account email",
    ]);
  });

  it.each([
    ["conflict", null, "Reports disagree"],
    ["stopped_by_core", null, "Stopped by Core"],
    [
      "stopped_by_core",
      "do_not_contact",
      "Stopped by Core: Marked do not contact",
    ],
    ["stopped_by_core", "do_not_email", "Stopped by Core: Marked do not email"],
    [
      "stopped_by_core",
      "suppressed",
      "Stopped by Core: The address is on the do-not-send list",
    ],
    ["stopped_by_mail_service", null, "Stopped by the mail service"],
    ["stopped", null, "Stopped before delivery"],
    ["queued", null, "No result recorded yet"],
    ["sent", null, "Sent"],
    ["delayed", null, "Delivery delayed"],
    ["delivered", null, "Delivered"],
    ["bounced", null, "Bounced"],
    ["failed", null, "Failed"],
    ["not_sent", null, "Not sent"],
    ["unknown", null, "Outcome unknown"],
  ])("words outcome %s with reason %s as %s", async (outcome, reason, text) => {
    await expect(
      lines([mail({ outcome, stop_reason: reason })]),
    ).resolves.toEqual([["Receipt", `Email · ${text}`]]);
  });

  it("adds that the person marked the mail as spam", async () => {
    await expect(lines([mail({ complained: true })])).resolves.toEqual([
      ["Receipt", "Email · Delivered · Marked as spam"],
    ]);
  });

  it("keeps a gift, a note and a mail of one day in order", async () => {
    const { timeline } = await open({
      messages: [mail()],
      activities: [
        {
          id: "note-1",
          type: "note",
          title: "Called",
          description: null,
          amount: null,
          date: "2026-12-20T16:00:00+00:00",
          created_at: "2026-12-20T16:00:00+00:00",
        },
        {
          id: "note-2",
          type: "note",
          title: "Visited",
          description: null,
          amount: null,
          date: "2026-12-20T09:00:00+00:00",
          created_at: "2026-12-20T09:00:00+00:00",
        },
      ],
      donations: [
        {
          id: "donation-1",
          tenant_id: TENANT,
          donor_id: DONOR,
          amount: 2500,
          currency: "usd",
          status: "completed",
          gift_date: "2026-12-20",
          created_at: "2026-12-20T14:00:00+00:00",
          is_recurring: false,
        },
      ],
    }).detail;

    expect(timeline.map((entry) => entry.id)).toEqual([
      "activity:note-1",
      "communication:0",
      "activity:note-2",
      "gift:donation-1",
    ]);
  });

  it.each([
    [50, false],
    [51, true],
  ])(
    "of %i messages shows at most 50, and says %s for cut",
    async (count, cut) => {
      const { timeline, timelineCommunicationTruncated } = await open({
        messages: Array.from({ length: count }, (_, index) =>
          mail({
            occurred_at: new Date(
              Date.UTC(2026, 11, 20) - index * 60_000,
            ).toISOString(),
          }),
        ),
      }).detail;

      expect(timeline).toHaveLength(50);
      expect(timeline.at(-1)?.id).toBe("communication:49");
      expect(timelineCommunicationTruncated).toBe(cut);
    },
  );

  it("fails the whole read when the messages can't be read", async () => {
    await expect(open({ readerFails: true }).detail).rejects.toMatchObject({
      status: 500,
    });
  });

  it("still answers not found when the person does not exist and the messages can't be read", async () => {
    await expect(
      open({ readerFails: true, donorId: "nobody" }).detail,
    ).rejects.toMatchObject({ status: 404 });
  });

  it("still answers not found when the person is gone and the message policy times out", async () => {
    await expect(
      open({ policyFails: true, donorId: "nobody" }).detail,
    ).rejects.toMatchObject({ status: 404 });
  });

  it("propagates a message policy timeout for an existing person", async () => {
    await expect(
      open({ policyFails: true, messages: [mail()] }).detail,
    ).rejects.toMatchObject({ name: "FieldPolicyReadError" });
  });

  it.each([
    "kind",
    "channel",
    "occurred_at",
    "outcome",
    "stop_reason",
    "complained",
  ])("fails, and never opens, without the policy of %s", async (field) => {
    const policies = communicationPolicyRows().filter(
      (row) => row.field_key !== field,
    );

    await expect(
      open({ messages: [mail()], policies }).detail,
    ).rejects.toMatchObject({
      status: 500,
      message: "Failed to load the person's messages.",
    });
  });

  it("refuses an outcome it has no words for", async () => {
    await expect(
      open({ messages: [mail({ outcome: "opened" })] }).detail,
    ).rejects.toMatchObject({ status: 500 });
  });

  it("lets nothing out that its policy does not name", async () => {
    const detail = await open({
      messages: [
        mail({ id: "event-7", recipient_address: "ada@example.test" }),
      ],
    }).detail;

    expect(JSON.stringify(detail)).not.toMatch(/event-7|ada@example/);
    expect(detail.timeline).toHaveLength(1);
  });
});
