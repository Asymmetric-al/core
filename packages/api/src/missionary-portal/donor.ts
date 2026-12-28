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

const SUBMISSION_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const KEY_CONFLICT_HINT = "partner_activity_key";

function readOptionalSubmissionKey(request: Request): string | null {
  const sent = request.headers.get("idempotency-key")?.trim();

  if (!sent) {
    return null;
  }

  if (!SUBMISSION_KEY.test(sent)) {
    throw new ApiHttpError(400, "Idempotency-Key must be a UUID.");
  }

  return sent.toLowerCase();
}

const preferredContactSchema = z.enum(["email", "phone", "text"], {
  error: "Nothing was saved. Preferred contact must be email, phone or text.",
});

const missionaryEditableFields = {
  name: z.string().trim().min(2).max(240),
  phone: z.string().max(80),
  mobile: z.string().max(80),
  work_phone: z.string().max(80),
  preferred_contact: preferredContactSchema,
  location: z.string().max(240),
  website: z.string().max(300),
  organization: z.string().max(240),
  spouse: z.string().max(180),
  birthday: z.string().max(40),
  anniversary: z.string().max(40),
};

const donorUpdateSchema = z
  .strictObject(missionaryEditableFields, {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? `Nothing was saved. These fields can’t be changed here: ${issue.keys.join(", ")}.`
        : undefined,
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, {
    error: "Change at least one field",
  });

const updateAccessSchema = z.strictObject({ removed: z.boolean() });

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

  if (input.preferred_contact !== undefined) {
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
    idempotencyKey?: string | null;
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
      p_idempotency_key: input.idempotencyKey ?? null,
    })
    .select("id")
    .single();

  if (
    result.error?.code === "23505" &&
    result.error.hint === KEY_CONFLICT_HINT
  ) {
    throw new ApiHttpError(
      409,
      "An earlier version of this note was already saved.",
      undefined,
      "idempotency_conflict",
      { cause: result.error },
    );
  }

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
      const idempotencyKey = readOptionalSubmissionKey(request);
      const input = donorActivitySchema.parse(await ensureJsonBody(request));

      await recordMissionaryDonorActivity({
        sessionClient,
        donorId,
        tenantId: scope.tenantId,
        assignmentId: scope.assignmentId,
        activityType: input.activityType,
        note: input.note,
        idempotencyKey,
      });

      return NextResponse.json({ ok: true }, { status: 201 });
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

const postActivityHandler = createDonorActivityPost();

export function createDonorUpdateAccessPut(readAuth = getAuthContext) {
  return withOperation<DonorParams>(
    async ({ sessionClient, auth, request }, routeContext) => {
      const params = await routeContext?.params;
      const donorId = params?.donorId ?? "";
      const scope = missionaryScope(auth);
      requireRouteUuid(donorId);
      const input = updateAccessSchema.parse(await ensureJsonBody(request));

      const result = await sessionClient.rpc("set_partner_update_access", {
        p_tenant_id: scope.tenantId,
        p_donor_id: donorId,
        p_removed: input.removed,
      });

      assertMutationSucceeded(result, "Unable to change who reads updates");

      return NextResponse.json({ ok: true });
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

const putUpdateAccessHandler = createDonorUpdateAccessPut();

export function PATCH(request: NextRequest, context: DonorParams) {
  return patchDonorHandler(request, context);
}

export function POST_ACTIVITY(request: NextRequest, context: DonorParams) {
  return postActivityHandler(request, context);
}

export function PUT_UPDATE_ACCESS(request: NextRequest, context: DonorParams) {
  return putUpdateAccessHandler(request, context);
}
