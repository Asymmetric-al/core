import { NextResponse } from "next/server";
import { z } from "zod";

import { type EveAdminMemoryAnswer } from "./answer";
import {
  createEveAdminMemory,
  deleteEveAdminMemory,
  setEveAdminMemoryAutoSave,
  updateEveAdminMemory,
} from "./control";
import {
  createEveAdminMemorySchema,
  deleteEveAdminMemorySchema,
  searchEveAdminMemorySchema,
  updateEveAdminMemorySchema,
} from "./schema";
import { loadEveAdminMemoryAdminView } from "./store";
import { ApiHttpError } from "../../shared/api-http-error";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";

const memberRowSchema = z.object({
  profile_id: z.string().min(1),
  user_id: z.string().min(1),
});

interface DirectoryLookupQuery extends PromiseLike<{
  data: unknown;
  error: { message?: string } | null;
}> {
  eq(column: string, value: string): DirectoryLookupQuery;
  limit(count: number): DirectoryLookupQuery;
}

interface DirectoryLookupClient {
  rpc(
    fn: "tenant_member_directory",
    args: { p_tenant_id: string },
  ): DirectoryLookupQuery;
}

async function requireVerifiedMemoryTenant(input: {
  auth: AuthenticatedContext;
  sessionClient: RequestSessionClient;
}): Promise<void> {
  // AL-2675 (NR-68): the profile must be the caller's own and their login a
  // live member of the request's tenant; the profile's tenant column is no authority.
  let bound = false;

  try {
    const directory = input.sessionClient as unknown as DirectoryLookupClient;

    const { data, error } = await directory
      .rpc("tenant_member_directory", { p_tenant_id: input.auth.tenantId })
      .eq("profile_id", input.auth.profileId)
      .eq("user_id", input.auth.userId)
      .limit(1);

    if (!error && Array.isArray(data)) {
      bound = z
        .array(memberRowSchema)
        .parse(data)
        .some(
          (row) =>
            row.profile_id === input.auth.profileId &&
            row.user_id === input.auth.userId,
        );
    }
  } catch {
    bound = false;
  }

  if (!bound) {
    throw new ApiHttpError(
      403,
      "Private memory requires a tenant-bound profile matching the authenticated tenant.",
    );
  }
}

function view(input: {
  auth: { profileId: string; tenantId: string };
  includeDeleted?: boolean;
  query?: string;
  sessionClient: RequestSessionClient;
}) {
  return loadEveAdminMemoryAdminView({
    ownerProfileId: input.auth.profileId,
    tenantId: input.auth.tenantId,
    includeDeleted: input.includeDeleted,
    query: input.query,
    sessionClient: input.sessionClient,
  });
}

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      await requireVerifiedMemoryTenant({ auth, sessionClient });
      const url = new URL(request.url);

      const search = searchEveAdminMemorySchema.parse({
        includeDeleted: url.searchParams.get("includeDeleted") ?? undefined,
        query: url.searchParams.get("query") ?? undefined,
      });

      return NextResponse.json({
        ...(await view({ auth, sessionClient, ...search })),
        requestId,
      } satisfies EveAdminMemoryAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load private Eve memory.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true, platformOperator: true },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      await requireVerifiedMemoryTenant({ auth, sessionClient });

      const parsed = createEveAdminMemorySchema.parse(
        await ensureJsonBody(request),
      );

      const mutation = await createEveAdminMemory({
        auth,
        sessionClient,
        ...parsed,
      });

      return NextResponse.json(
        {
          ...(await view({ auth, sessionClient })),
          mutation,
          requestId,
        } satisfies EveAdminMemoryAnswer,
        { status: mutation.stored ? 201 : 422 },
      );
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to create private Eve memory.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true, platformOperator: true },
);

export const PATCH = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      await requireVerifiedMemoryTenant({ auth, sessionClient });

      const parsed = updateEveAdminMemorySchema.parse(
        await ensureJsonBody(request),
      );

      const mutation =
        parsed.action === "edit"
          ? await updateEveAdminMemory({ auth, sessionClient, ...parsed })
          : (await setEveAdminMemoryAutoSave({
              auth,
              sessionClient,
              ...parsed,
            }),
            { stored: true as const });

      return NextResponse.json(
        {
          ...(await view({ auth, sessionClient })),
          mutation,
          requestId,
        } satisfies EveAdminMemoryAnswer,
        { status: "stored" in mutation && !mutation.stored ? 422 : 200 },
      );
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to update private Eve memory.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true, platformOperator: true },
);

export const DELETE = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      await requireVerifiedMemoryTenant({ auth, sessionClient });

      const parsed = deleteEveAdminMemorySchema.parse(
        await ensureJsonBody(request),
      );

      await deleteEveAdminMemory({ auth, sessionClient, ...parsed });

      return NextResponse.json({
        ...(await view({ auth, sessionClient })),
        mutation: { deleted: true },
        requestId,
      } satisfies EveAdminMemoryAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to delete private Eve memory.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true, platformOperator: true },
);
