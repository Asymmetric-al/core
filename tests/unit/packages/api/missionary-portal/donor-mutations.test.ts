import { describe, expect, it } from "vitest";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { z } from "zod";

import {
  recordMissionaryDonorActivity,
  updateMissionaryDonor,
} from "../../../../../packages/api/src/missionary-portal/donor";
import { toApiHttpError } from "../../../../../packages/api/src/shared/http-errors";

const TARGET = {
  tenantId: "tenant-1",
  assignmentId: "assignment-1",
  donorId: "donor-1",
};

function entryClient(answer: string | { id: string }) {
  const rpc: [string, unknown][] = [];
  const from: string[] = [];

  const client = createFakeSupabaseClient(async () => Response.json(answer));
  const schema = client.schema("public");

  client.rpc = (...params) => {
    const [name, args] = params;

    rpc.push([name, args]);

    return schema.rpc(...params);
  };

  client.from = (table: string) => {
    from.push(table);
    throw new Error("unexpected table read");
  };

  return { client, rpc, from };
}

describe("missionary donor mutations", () => {
  it("maps zod union validation errors to nested field messages", () => {
    const schema = z.union([
      z.object({ tags: z.array(z.string()) }).strict(),
      z
        .object({
          email: z.email(),
        })
        .strict(),
    ]);

    const error = schema.safeParse({ email: "not-an-email" }).error;
    expect(error).toBeDefined();

    const apiError = toApiHttpError(error);
    expect(apiError.status).toBe(400);
    expect(apiError.message).toMatch(/invalid email/i);
    expect(apiError.message).not.toBe("Invalid input");
  });

  it("records donor activity through the workspace entry alone, which decides whether the partner is shown where it writes (D-18, AL-2678 WP5 rest part C, fix round C2: no guard read before it)", async () => {
    const supabase = entryClient({ id: "activity-1" });

    await recordMissionaryDonorActivity({
      sessionClient: supabase.client,
      ...TARGET,
      activityType: "call",
      note: "Left voicemail",
      now: new Date("2026-05-21T12:00:00.000Z"),
    });

    expect(supabase.rpc).toContainEqual([
      "record_missionary_partner_activity",
      {
        p_tenant_id: "tenant-1",
        p_donor_id: "donor-1",
        p_type: "call",
        p_title: "Phone Call",
        p_note: "Left voicemail",
        p_date: "2026-05-21T12:00:00.000Z",
      },
    ]);
    expect(supabase.from).toEqual([]);
  });

  it("sends a tags body through update_missionary_partner with no tags in its patch, the caller session naming the worker (D-18, fix round C2: no donor read or update by the route; audit C1 F1: tags are not a missionary's to write)", async () => {
    const supabase = entryClient("donor-1");

    await updateMissionaryDonor({
      sessionClient: supabase.client,
      ...TARGET,
      patch: { tags: ["monthly-partner", "newsletter"] },
    });

    expect(supabase.rpc).toContainEqual([
      "update_missionary_partner",
      {
        p_tenant_id: "tenant-1",
        p_donor_id: "donor-1",
        p_patch: {},
      },
    ]);
    expect(supabase.from).toEqual([]);
  });

  it("builds donor profile updates server-side, with no e-mail and no timestamp from the client (fix round F17 case 1; fix round C2: the entry stamps updated_at)", async () => {
    const supabase = entryClient("donor-1");

    await updateMissionaryDonor({
      sessionClient: supabase.client,
      ...TARGET,
      patch: {
        name: " Ada Lovelace ",
        phone: "",
        mobile: "555-0101",
        work_phone: "",
        preferred_contact: "email",
        type: "Individual",
        status: "Active",
        frequency: "Monthly",
        location: "",
        website: "",
        organization: "",
        title: "",
        spouse: "",
        birthday: "",
        anniversary: "",
        notes: "",
        street: "1 Analytical Engine Way",
        street2: "",
        city: "London",
        state: "",
        zip: "",
      },
    });

    const [name, body] = defined(supabase.rpc[0]);
    expect(name).toBe("update_missionary_partner");
    const args = z.object({ p_patch: z.looseObject({}) }).parse(body);

    expect(args.p_patch).toEqual({
      name: "Ada Lovelace",
      phone: null,
      mobile: "555-0101",
      work_phone: null,
      preferred_contact: "email",
      location: null,
      website: null,
      organization: null,
      spouse: null,
      birthday: null,
      anniversary: null,
    });
    expect(args.p_patch).not.toHaveProperty("email");
    expect(args.p_patch).not.toHaveProperty("updated_at");

    for (const field of [
      "type",
      "status",
      "frequency",
      "title",
      "notes",
      "address",
      "tags",
    ]) {
      expect(args.p_patch, field).not.toHaveProperty(field);
    }
  });
});
