"use client";

import {
  identityAnswerSchema,
  identityWithPhotoAnswerSchema,
} from "@asym/api/admin/worker-clearance/contract";
import { membershipInvitationListSchema } from "@asym/api/admin/members/invitation-answer";
import type { MembershipInvitationSummary } from "@asym/api/admin/members/invitation-answer";
import {
  FAILURE_TEXT,
  NOT_PERMITTED_TEXT,
  OUTCOME_UNKNOWN_TEXT,
  aliasWarningsEnvelopeSchema,
  fundNamesEnvelopeSchema,
  inviteEnvelopeSchema,
  legalEntitiesEnvelopeSchema,
  realPhotoEnvelopeSchema,
  restrictPreviewEnvelopeSchema,
  withdrawnPagesEnvelopeSchema,
  workerEnvelopeSchema,
  workerListEnvelopeSchema,
  workerRefusalSchema,
} from "@asym/api/admin/workers/envelopes";
import type {
  RealPhotoChange,
  RevealedIdentity,
  SecurityLevel,
  Worker,
} from "@asym/api/admin/workers/envelopes";
import { useListLoadOptions } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  readRouteBody,
  RefusedWrite,
  UnknownOutcomeError,
  writeRouteWithRefusal,
} from "../route-answer";
import type { RouteBody } from "../route-answer";

import { z } from "zod";

export {
  NOT_PERMITTED_TEXT,
  OUTCOME_UNKNOWN_TEXT,
  SECURITY_LEVELS,
  isIdentityProtected,
  workerSchema,
  type AliasSource,
  type AliasWarning,
  type FundName,
  type RestrictionBasis,
  type RestrictionPage,
  type RevealedIdentity,
  type SecurityLevel,
  type Worker,
  type WorkerInvitation,
  type WorkerLegalEntity,
} from "@asym/api/admin/workers/envelopes";

export const LEVEL_LABELS: Record<SecurityLevel, string> = {
  standard: "Standard",
  sensitive: "Sensitive",
  restricted: "Restricted",
  high_risk: "High risk",
};

export const SAFETY_CAPABILITY = "safety.restrict_publication";
export const MEMBERS_CAPABILITY = "people.manage_members";

export const WORKERS_QUERY_KEY = ["admin", "workers"] as const;

const ALIAS_WARNINGS_QUERY_KEY = [
  ...WORKERS_QUERY_KEY,
  "alias-warnings",
] as const;

const FUND_NAMES_QUERY_KEY = [...WORKERS_QUERY_KEY, "fund-names"] as const;

export function workerQueryKey(assignmentId: string) {
  return [...WORKERS_QUERY_KEY, assignmentId] as const;
}

export function invitationQueryKey(assignmentId: string) {
  return [...workerQueryKey(assignmentId), "invitation"] as const;
}

export const SECURITY_CHANGE = "security";

export class WorkerRequestError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(
    status: number,
    code: string | null,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "WorkerRequestError";
    this.status = status;
    this.code = code;
  }
}

function workerRefusal(status: number, payload: RouteBody): WorkerRequestError {
  const parsed = workerRefusalSchema.safeParse(payload);
  const refusal = parsed.success ? parsed.data : null;
  const code = refusal && "code" in refusal ? refusal.code : null;

  let message = refusal?.error ?? FAILURE_TEXT;

  if (status === 403 && code !== "FRESH_PROOF_REQUIRED") {
    message =
      refusal && code === "NOT_PERMITTED" ? refusal.error : NOT_PERMITTED_TEXT;
  }

  return new WorkerRequestError(status, code, message);
}

const clearanceRefusalSchema = z.object({
  error: z.string().min(1),
  code: z.string().optional(),
});

const NEEDS_ACCESS_TEXT =
  "You need security clearance or current access to this worker to see their legal name.";

function clearanceRefusal(
  status: number,
  payload: RouteBody,
): WorkerRequestError {
  const refusal = clearanceRefusalSchema.safeParse(payload).data;
  const code = refusal?.code ?? null;

  return new WorkerRequestError(
    status,
    code,
    status === 403 && code === null
      ? NEEDS_ACCESS_TEXT
      : (refusal?.error ?? FAILURE_TEXT),
  );
}

async function getJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const response = await ownApiFetch(path, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });

  if (!response.ok) {
    throw workerRefusal(response.status, await readRouteBody(response));
  }

  const parsed = schema.safeParse(await response.json().catch(() => null));

  if (!parsed.success) {
    throw new WorkerRequestError(response.status, null, FAILURE_TEXT, {
      cause: parsed.error,
    });
  }

  return parsed.data;
}

async function sendChange<T>(
  path: string,
  init: {
    method: "POST" | "DELETE";
    headers?: Record<string, string>;
    body: BodyInit;
  },
  schema: z.ZodType<T>,
  unknown: string = OUTCOME_UNKNOWN_TEXT,
  refusal = workerRefusal,
): Promise<T> {
  try {
    return await writeRouteWithRefusal(
      () =>
        ownApiFetch(path, {
          ...init,
          credentials: "same-origin",
          headers: { accept: "application/json", ...init.headers },
        }),
      schema,
      workerRefusalSchema,
      { refused: FAILURE_TEXT, unknown },
    );
  } catch (error) {
    if (error instanceof RefusedWrite) {
      throw refusal(error.status, error.payload);
    }

    throw error;
  }
}

function postJson<T>(
  path: string,
  body: RouteBody,
  schema: z.ZodType<T>,
  unknown: string = OUTCOME_UNKNOWN_TEXT,
  refusal = workerRefusal,
): Promise<T> {
  return sendChange(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    schema,
    unknown,
    refusal,
  );
}

const FRESH = {
  staleTime: 0,
  refetchOnWindowFocus: true,
  retry: false,
} as const;

export function useWorkers() {
  return useQuery({
    ...FRESH,
    queryKey: WORKERS_QUERY_KEY,
    queryFn: async () =>
      (await getJson("/api/admin/workers", workerListEnvelopeSchema)).workers,
    ...useListLoadOptions(WORKERS_QUERY_KEY, 0),
  });
}

export function useWorker(assignmentId: string) {
  const key = workerQueryKey(assignmentId);

  return useQuery({
    ...FRESH,
    queryKey: key,
    ...useListLoadOptions(key, 0),
    queryFn: async () =>
      (
        await getJson(
          `/api/admin/workers/${encodeURIComponent(assignmentId)}`,
          workerEnvelopeSchema,
        )
      ).worker,
  });
}

export function useAliasWarnings(enabled: boolean) {
  return useQuery({
    ...FRESH,
    queryKey: ALIAS_WARNINGS_QUERY_KEY,
    enabled,
    queryFn: async () =>
      (
        await getJson(
          "/api/admin/workers/alias-warnings",
          aliasWarningsEnvelopeSchema,
        )
      ).warnings,
    ...useListLoadOptions(ALIAS_WARNINGS_QUERY_KEY, 0),
  });
}

export function useFundNames(enabled: boolean) {
  return useQuery({
    ...FRESH,
    queryKey: FUND_NAMES_QUERY_KEY,
    enabled,
    queryFn: async () =>
      (await getJson("/api/admin/workers/fund-names", fundNamesEnvelopeSchema))
        .funds,
    ...useListLoadOptions(FUND_NAMES_QUERY_KEY, 0),
  });
}

export type RestrictionChange = {
  level?: SecurityLevel;
  alias?: string;
  doNotPublish?: true;
};

export function useRestrictionPreview(
  assignmentId: string,
  { level, alias, doNotPublish }: RestrictionChange,
  enabled: boolean,
) {
  const body = { level, alias, doNotPublish };

  return useQuery({
    ...FRESH,
    refetchOnWindowFocus: false,
    gcTime: 0,
    queryKey: ["admin", "worker-restriction-preview", assignmentId, body],
    enabled,
    queryFn: () =>
      postJson(
        `/api/admin/workers/${encodeURIComponent(assignmentId)}/restrict/preview`,
        body,
        restrictPreviewEnvelopeSchema,
      ),
  });
}

export function useWithdrawnPages(assignmentId: string) {
  return useQuery({
    ...FRESH,
    queryKey: [...workerQueryKey(assignmentId), "withdrawn-pages"] as const,
    queryFn: () =>
      getJson(
        `/api/admin/workers/${encodeURIComponent(assignmentId)}/withdrawn-pages`,
        withdrawnPagesEnvelopeSchema,
      ),
  });
}

export type WorkerCommand =
  | {
      kind: "restrict";
      body: RestrictionChange & { aliasIsPseudonym?: true; reason: string };
    }
  | {
      kind: "lift";
      body: { level?: SecurityLevel; clearDoNotPublish?: true; reason: string };
    }
  | { kind: "confirm"; body: { level: SecurityLevel; reason: string } };

export function useWorkerCommand(assignmentId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (command: WorkerCommand) => {
      const { worker } = await postJson(
        `/api/admin/workers/${encodeURIComponent(assignmentId)}/${command.kind}`,
        command.body,
        workerEnvelopeSchema,
      );

      if (worker.assignmentId !== assignmentId) {
        throw new UnknownOutcomeError(OUTCOME_UNKNOWN_TEXT);
      }

      return worker;
    },
    onSettled: () => {
      queryClient
        .invalidateQueries({ queryKey: WORKERS_QUERY_KEY })
        .catch(globalThis.reportError);
    },
  });
}

export type CreateWorkerBody = {
  displayName: string;
  legalName: string;
  realCountry?: string;
  preciseLocation?: string;
  level?: SecurityLevel;
  alias?: string;
  aliasIsPseudonym?: true;
  legalEntityId?: string;
  reason: string;
};

export function useWorkerLegalEntities(
  enabled: boolean,
  organizationId: string | null,
) {
  return useQuery({
    ...FRESH,
    queryKey: ["admin", "worker-legal-entities", organizationId] as const,
    enabled,
    queryFn: async () =>
      (
        await getJson(
          "/api/admin/workers/legal-entities",
          legalEntitiesEnvelopeSchema,
        )
      ).legalEntities,
  });
}

export function useCreateWorker() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (body: CreateWorkerBody) =>
      (
        await postJson(
          "/api/admin/workers",
          body,
          workerEnvelopeSchema,
          "Check the worker list before trying again to avoid a duplicate.",
        )
      ).worker,
    onSettled: () => {
      queryClient
        .invalidateQueries({ queryKey: WORKERS_QUERY_KEY })
        .catch(globalThis.reportError);
    },
  });
}

export async function readInvitations(): Promise<
  MembershipInvitationSummary[]
> {
  const answer = await getJson(
    "/api/admin/members/invitations",
    membershipInvitationListSchema,
  );

  return answer.invitations;
}

export function useInviteWorker(assignmentId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (body: { email: string; reason: string }) =>
      postJson(
        `/api/admin/workers/${encodeURIComponent(assignmentId)}/invite`,
        body,
        inviteEnvelopeSchema,
        "Don’t send another invitation until you know whether this one was created.",
      ),
    onSettled: () => {
      queryClient
        .invalidateQueries({ queryKey: WORKERS_QUERY_KEY })
        .catch(globalThis.reportError);
    },
  });
}

export type OpenedIdentity = RevealedIdentity & {
  realPhotoAssetId: string | null;
};

const openedIdentitySchema = z.union([
  identityWithPhotoAnswerSchema,
  identityAnswerSchema,
]);

export async function revealWorkerIdentity(
  partyId: string,
  reason: string,
): Promise<OpenedIdentity> {
  const identity = await postJson(
    `/api/admin/worker-clearance/workers/${encodeURIComponent(partyId)}/reveal?includePhoto=1`,
    { reason },
    openedIdentitySchema.refine((answer) => answer.party_id === partyId),
    OUTCOME_UNKNOWN_TEXT,
    clearanceRefusal,
  );

  return {
    legalName: identity.legal_name,
    realCountry: identity.real_country,
    preciseLocation: identity.precise_location,
    realPhotoAssetId:
      "real_photo_asset_id" in identity ? identity.real_photo_asset_id : null,
  };
}

const realPhotoPath = (assignmentId: string) =>
  `/api/admin/workers/${encodeURIComponent(assignmentId)}/real-photo`;

export function setRealPhoto(
  assignmentId: string,
  file: File,
  reason: string,
): Promise<RealPhotoChange> {
  const body = new FormData();
  body.set("reason", reason);
  body.set("file", file);

  return sendChange(
    realPhotoPath(assignmentId),
    { method: "POST", body },
    realPhotoEnvelopeSchema.refine((answer) => answer.hasRealPhoto),
  );
}

export function removeRealPhoto(
  assignmentId: string,
  reason: string,
): Promise<RealPhotoChange> {
  return sendChange(
    realPhotoPath(assignmentId),
    {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason }),
    },
    realPhotoEnvelopeSchema.refine((answer) => !answer.hasRealPhoto),
  );
}

export function isUnreviewed(worker: Pick<Worker, "securityLevelSource">) {
  return worker.securityLevelSource === "unreviewed_default";
}
