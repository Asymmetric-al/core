import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  recordMissionaryDonorActivity,
  updateMissionaryDonor,
  updateMissionaryDonorTags,
} from "../../../../../packages/api/src/missionary-portal/donor";
import { toApiHttpError } from "../../../../../packages/api/src/shared/http-errors";

const TARGET = {
  tenantId: "tenant-1",
  assignmentId: "assignment-1",
  donorId: "donor-1",
};

function entryClient(answer: unknown) {
  const activity = {
    select: vi.fn(() => activity),
    single: vi.fn(() => Promise.resolve({ data: answer, error: null })),
  };
  return {
    rpc: vi.fn((name: string) =>
      name === "missionary_workspace_activity_create"
        ? activity
        : Promise.resolve({ data: answer, error: null }),
    ),
    from: vi.fn(),
  };
}

describe("missionary donor mutations", () => {
  it("maps zod union validation errors to nested field messages", () => {
    const requireFromApi = createRequire(
      path.join(
        fileURLToPath(
          new URL("../../../../../packages/api/package.json", import.meta.url),
        ),
      ),
    );
    const { z } = requireFromApi("zod") as typeof import("zod");

    const schema = z.union([
      z.object({ tags: z.array(z.string()) }).strict(),
      z
        .object({
          email: z.string().email(),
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
      supabaseAdmin: supabase as never,
      ...TARGET,
      activityType: "call",
      note: "Left voicemail",
      now: new Date("2026-05-21T12:00:00.000Z"),
    });

    expect(supabase.rpc).toHaveBeenCalledWith(
      "missionary_workspace_activity_create",
      {
        p_tenant_id: "tenant-1",
        p_assignment_id: "assignment-1",
        p_donor_id: "donor-1",
        p_type: "call",
        p_title: "Phone Call",
        p_note: "Left voicemail",
        p_date: "2026-05-21T12:00:00.000Z",
      },
    );
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("writes donor tags through missionary_workspace_donor_write, the organization and membership naming the worker (D-18, fix round C2: no donor read or update by the route)", async () => {
    const supabase = entryClient("donor-1");

    await updateMissionaryDonorTags({
      supabaseAdmin: supabase as never,
      ...TARGET,
      tags: ["monthly-partner", "newsletter"],
    });

    expect(supabase.rpc).toHaveBeenCalledWith(
      "missionary_workspace_donor_write",
      {
        p_tenant_id: "tenant-1",
        p_assignment_id: "assignment-1",
        p_donor_id: "donor-1",
        p_patch: { tags: ["monthly-partner", "newsletter"] },
      },
    );
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("builds donor profile updates server-side, with no e-mail and no timestamp from the client (fix round F17 case 1; fix round C2: the entry stamps updated_at)", async () => {
    const supabase = entryClient("donor-1");

    await updateMissionaryDonor({
      supabaseAdmin: supabase as never,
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

    const [, args] = supabase.rpc.mock.calls[0] as [
      string,
      { p_patch: Record<string, unknown> },
    ];
    expect(args.p_patch).toEqual({
      name: "Ada Lovelace",
      phone: null,
      mobile: "555-0101",
      work_phone: null,
      preferred_contact: "email",
      type: "Individual",
      status: "Active",
      frequency: "Monthly",
      location: null,
      website: null,
      organization: null,
      title: null,
      spouse: null,
      birthday: null,
      anniversary: null,
      notes: null,
      address: {
        street: "1 Analytical Engine Way",
        street2: "",
        city: "London",
        state: "",
        zip: "",
        country: "USA",
      },
    });
    expect(args.p_patch).not.toHaveProperty("email");
    expect(args.p_patch).not.toHaveProperty("updated_at");
  });
});
