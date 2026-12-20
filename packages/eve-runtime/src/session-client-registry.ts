import { resolveEveSandboxNetworkDecision } from "@asym/api/eve/sandbox";
import type { EveSandboxNetworkDecision } from "@asym/api/eve/sandbox";
import { identityFromEveSessionAuthSnapshot } from "@asym/api/eve/session-ownership";
import type {
  EveSessionAuthSnapshot,
  EveSessionIdentity,
} from "@asym/api/eve/session-ownership";

import { resolveEveSpecialistIdentity } from "./specialists/identity";

import type { RequestSessionClient } from "@asym/api/shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

interface BoundAdminSession {
  client: RequestSessionClient;
  expiresAt: number;
  tenantId: string;
  userId: string;
}

const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_BOUND_SESSIONS = 500;

const pendingRequestClients = new WeakMap<Request, RequestSessionClient>();

const boundAdminSnapshots = new WeakMap<
  EveSessionAuthSnapshot,
  BoundAdminSession
>();

const boundAdminSessions = new Map<string, BoundAdminSession>();

let githubWorkerAdminClientProvider:
  | (() => Promise<AdminSupabaseClient | null>)
  | null = null;

function pruneExpiredSessions(now: number): void {
  for (const [sessionId, entry] of boundAdminSessions) {
    if (entry.expiresAt <= now) {
      boundAdminSessions.delete(sessionId);
    }
  }

  while (boundAdminSessions.size > MAX_BOUND_SESSIONS) {
    const oldest = boundAdminSessions.keys().next().value;

    if (!oldest) {
      break;
    }

    boundAdminSessions.delete(oldest);
  }
}

export function registerPendingAdminRequestClient(
  request: Request,
  client: RequestSessionClient,
): void {
  pendingRequestClients.set(request, client);
}

export function takePendingAdminRequestClient(
  request: Request,
): RequestSessionClient | undefined {
  const client = pendingRequestClients.get(request);
  pendingRequestClients.delete(request);

  return client;
}

export function bindAdminSnapshotClient(
  snapshot: EveSessionAuthSnapshot,
  input: {
    client: RequestSessionClient;
    tenantId: string;
    userId: string;
  },
): void {
  boundAdminSnapshots.set(snapshot, {
    client: input.client,
    expiresAt: Date.now() + SESSION_TTL_MS,
    tenantId: input.tenantId,
    userId: input.userId,
  });
}

export function getAdminSnapshotClient(
  snapshot: EveSessionAuthSnapshot | null | undefined,
  input: {
    tenantId: string;
    userId: string;
  },
): RequestSessionClient | undefined {
  if (!snapshot) {
    return undefined;
  }

  const entry = boundAdminSnapshots.get(snapshot);

  if (!entry) {
    return undefined;
  }

  if (entry.expiresAt <= Date.now()) {
    boundAdminSnapshots.delete(snapshot);

    return undefined;
  }

  if (entry.tenantId !== input.tenantId || entry.userId !== input.userId) {
    return undefined;
  }

  return entry.client;
}

export function clearAdminSnapshotClientForTest(
  snapshot: EveSessionAuthSnapshot,
): void {
  boundAdminSnapshots.delete(snapshot);
}

export function bindAdminSessionClient(input: {
  client: RequestSessionClient;
  sessionId: string;
  tenantId: string;
  userId: string;
}): void {
  const now = Date.now();
  pruneExpiredSessions(now);
  boundAdminSessions.set(input.sessionId, {
    client: input.client,
    expiresAt: now + SESSION_TTL_MS,
    tenantId: input.tenantId,
    userId: input.userId,
  });
}

export function getAdminSessionClient(input: {
  sessionId: string;
  tenantId: string;
  userId: string;
}): RequestSessionClient | undefined {
  const entry = boundAdminSessions.get(input.sessionId);

  if (!entry) {
    return undefined;
  }

  if (entry.expiresAt <= Date.now()) {
    boundAdminSessions.delete(input.sessionId);

    return undefined;
  }

  if (entry.tenantId !== input.tenantId || entry.userId !== input.userId) {
    return undefined;
  }

  return entry.client;
}

export function clearBoundAdminSessionClientsForTest(): void {
  boundAdminSessions.clear();
}

export function registerGithubWorkerAdminClientProvider(
  provider: (() => Promise<AdminSupabaseClient | null>) | null,
): void {
  githubWorkerAdminClientProvider = provider;
}

export async function resolveGithubWorkerAdminClient(
  auth: EveSessionAuthSnapshot | null,
): Promise<AdminSupabaseClient | null> {
  if (auth?.authenticator !== "github-webhook") {
    return null;
  }

  if (!githubWorkerAdminClientProvider) {
    return null;
  }

  return await githubWorkerAdminClientProvider();
}

export async function resolveSandboxBootstrapNetworkDecision(): Promise<EveSandboxNetworkDecision> {
  const client = githubWorkerAdminClientProvider
    ? await githubWorkerAdminClientProvider()
    : null;

  return await resolveEveSandboxNetworkDecision(
    client ? { supabaseAdmin: client, workerMode: true } : undefined,
  );
}

export type EveRuntimeDbAccess =
  | {
      kind: "session";
      identity: EveSessionIdentity;
      sessionClient: RequestSessionClient;
      tenantId: string;
    }
  | {
      kind: "worker";
      identity: EveSessionIdentity;
      supabaseAdmin: AdminSupabaseClient;
      tenantId: string;
    };

export async function resolveEveRuntimeDbAccess(input: {
  auth?: EveSessionAuthSnapshot | null;
  rootSessionId?: string;
  sessionId: string;
}): Promise<EveRuntimeDbAccess | null> {
  const auth = input.auth ?? null;
  const adminIdentity = identityFromEveSessionAuthSnapshot(auth);

  if (adminIdentity) {
    const sessionClient =
      getAdminSnapshotClient(auth, {
        tenantId: adminIdentity.tenantId,
        userId: adminIdentity.actorId,
      }) ??
      (input.rootSessionId
        ? getAdminSessionClient({
            sessionId: input.rootSessionId,
            tenantId: adminIdentity.tenantId,
            userId: adminIdentity.actorId,
          })
        : undefined) ??
      getAdminSessionClient({
        sessionId: input.sessionId,
        tenantId: adminIdentity.tenantId,
        userId: adminIdentity.actorId,
      });

    if (!sessionClient) {
      return null;
    }

    return {
      kind: "session",
      identity: adminIdentity,
      sessionClient,
      tenantId: adminIdentity.tenantId,
    };
  }

  if (auth?.authenticator === "github-webhook") {
    const supabaseAdmin = await resolveGithubWorkerAdminClient(auth);

    if (!supabaseAdmin) {
      return null;
    }

    const identity = resolveEveSpecialistIdentity(auth);

    return {
      kind: "worker",
      identity,
      supabaseAdmin,
      tenantId: identity.tenantId,
    };
  }

  return null;
}

export async function resolveSandboxClientContext(input: {
  auth?: EveSessionAuthSnapshot | null;
  rootSessionId?: string;
  sessionId: string;
}) {
  const access = await resolveEveRuntimeDbAccess(input);

  if (access?.kind === "session") {
    return {
      sessionClient: access.sessionClient,
      tenantId: access.tenantId,
    };
  }

  return access
    ? {
        supabaseAdmin: access.supabaseAdmin,
        tenantId: access.tenantId,
        workerMode: true,
      }
    : undefined;
}
