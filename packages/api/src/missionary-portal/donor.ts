import { getAuthContext } from "@asym/auth/context";
import { toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  ApiHttpError,
  ensureJsonBody,
  toApiHttpError,
} from "../shared/http-errors";
import { missionaryScope } from "../shared/missionary-authority";
import { requireRouteUuid } from "../shared/route-uuid";
import { withOperation } from "../shared/with-operation";

import type { RequestSessionClient } from "../shared/request-session-client";

const donorActivityTypeSchema = z.enum(["note", "call", "meeting", "email"]);

const donorActivitySchema = z
  .object({
    activityType: donorActivityTypeSchema,
    note: z.string().trim().min(1).max(4000),
  })
  .strict();

const donorTypeSchema = z.enum(["Individual", "Organization", "Church"]);
const donorStatusSchema = z.enum(["Active", "Lapsed", "New", "At Risk"]);
const preferredContactSchema = z.enum(["email", "phone", "text"]);

const missionaryEditableFields = {
  name: z.string().trim().min(2).max(240),
  phone: z.string().max(80),
  mobile: z.string().max(80),
  work_phone: z.string().max(80),
  preferred_contact: preferredContactSchema.nullable(),
  location: z.string().max(240),
  website: z.string().max(300),
  organization: z.string().max(240),
  spouse: z.string().max(180),
  birthday: z.string().max(40),
  anniversary: z.string().max(40),
};

const fieldsNotWrittenByMissionary = {
  type: donorTypeSchema,
  status: donorStatusSchema,
  frequency: z.string().trim().max(120),
  title: z.string().max(180),
  notes: z.string().max(4000),
  street: z.string().max(240),
  street2: z.string().max(240),
  city: z.string().max(180),
  state: z.string().max(80),
  zip: z.string().max(40),
  tags: z.array(z.string().trim().min(1).max(80)).max(40),
};

const donorUpdateSchema = z
  .object({ ...missionaryEditableFields, ...fieldsNotWrittenByMissionary })
  .partial()
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "Change at least one field",
  });

type DonorActivityType = z.infer<typeof donorActivityTypeSchema>;

type DonorUpdateInput = z.infer<typeof donorUpdateSchema>;

type WorkspaceDonorInput = {
  sessionClient: Pick<RequestSessionClient, "rpc">;
  tenantId: string;
  assignmentId: string;
  donorId: string;
};

type DonorParams = { params: Promise<{ donorId: string }> };

const DONOR_ACTIVITY_TITLES: Record<DonorActivityType, string> = {
  note: "Note",
  call: "Phone Call",
  meeting: "Meeting",
  email: "Email",
};

function optionalText(value: string): string | null {
  const trimmed = value.trim();

  return trimmed.length > 0 ? trimmed : null;
}

const OPTIONAL_TEXT_FIELDS = [
  "phone",
  "mobile",
  "work_phone",
  "location",
  "website",
  "organization",
  "spouse",
  "birthday",
  "anniversary",
] as const;

function toDonorUpdatePayload(input: DonorUpdateInput): JsonObject {
  const payload: JsonObject = {};

  if (input.name !== undefined) {
    payload.name = input.name.trim();
  }

  for (const field of OPTIONAL_TEXT_FIELDS) {
    const value = input[field];

    if (value !== undefined) {
      payload[field] = optionalText(value);
    }
  }

  if (
    input.preferred_contact !== null &&
    input.preferred_contact !== undefined
  ) {
    payload.preferred_contact = input.preferred_contact;
  }

  return payload;
}

function assertMutationSucceeded(
  result: {
    data: unknown;
    error: { code?: string; message: string } | null;
  },
  fallbackMessage: string,
) {
  const hasData = Boolean(result.data);

  if (result.error?.code === "PGRST116" || (!result.error && !hasData)) {
    throw new ApiHttpError(404, "Donor relationship not found");
  }

  if (result.error) {
    throw toApiHttpError(result.error, fallbackMessage);
  }
}

export async function recordMissionaryDonorActivity(
  input: WorkspaceDonorInput & {
    activityType: DonorActivityType;
    note: string;
    now?: Date;
  },
) {
  const result = await input.sessionClient
    .rpc("record_missionary_partner_activity", {
      p_tenant_id: input.tenantId,
      p_donor_id: input.donorId,
      p_type: input.activityType,
      p_title: DONOR_ACTIVITY_TITLES[input.activityType],
      p_note: input.note,
      p_date: (input.now ?? new Date()).toISOString(),
    })
    .select("id")
    .single();

  assertMutationSucceeded(result, "Unable to record activity");
}

async function writeMissionaryDonor(
  input: WorkspaceDonorInput & { patch: JsonObject },
  fallbackMessage: string,
) {
  const result = await input.sessionClient.rpc("update_missionary_partner", {
    p_tenant_id: input.tenantId,
    p_donor_id: input.donorId,
    p_patch: toJsonObject(input.patch),
  });

  assertMutationSucceeded(result, fallbackMessage);
}

export function updateMissionaryDonor(
  input: WorkspaceDonorInput & { patch: DonorUpdateInput },
) {
  return writeMissionaryDonor(
    { ...input, patch: toDonorUpdatePayload(input.patch) },
    "Unable to update donor",
  );
}

export function createDonorPatch(readAuth = getAuthContext) {
  return withOperation<DonorParams>(
    async ({ sessionClient, auth, request }, routeContext) => {
      const params = await routeContext?.params;
      const donorId = params?.donorId ?? "";
      const scope = missionaryScope(auth);
      requireRouteUuid(donorId);
      const input = donorUpdateSchema.parse(await ensureJsonBody(request));

      const target = {
        sessionClient,
        tenantId: scope.tenantId,
        assignmentId: scope.assignmentId,
        donorId,
      };

      await updateMissionaryDonor({ ...target, patch: input });

      return NextResponse.json({ ok: true });
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

const patchDonorHandler = createDonorPatch();

export function createDonorActivityPost(readAuth = getAuthContext) {
  return withOperation<DonorParams>(
    async ({ sessionClient, auth, request }, routeContext) => {
      const params = await routeContext?.params;
      const donorId = params?.donorId ?? "";
      const scope = missionaryScope(auth);
      requireRouteUuid(donorId);
      const input = donorActivitySchema.parse(await ensureJsonBody(request));

      await recordMissionaryDonorActivity({
        sessionClient,
        donorId,
        tenantId: scope.tenantId,
        assignmentId: scope.assignmentId,
        activityType: input.activityType,
        note: input.note,
      });

      return NextResponse.json({ ok: true }, { status: 201 });
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

const postActivityHandler = createDonorActivityPost();

export function PATCH(request: NextRequest, context: DonorParams) {
  return patchDonorHandler(request, context);
}

export function POST_ACTIVITY(request: NextRequest, context: DonorParams) {
  return postActivityHandler(request, context);
}
