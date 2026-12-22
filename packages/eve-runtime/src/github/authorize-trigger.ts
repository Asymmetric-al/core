import { z } from "zod";

import {
  isGithubJsonObject,
  isNumber,
  isObjectValue,
  isString,
} from "../value-guards";

import type { GithubJsonValue } from "../value-guards";

/** Authorization for a signature-verified GitHub event, before Eve starts a turn. */
const CORE = "/repos/Asymmetric-al/core";
const WRITE_ROLES = new Set(["write", "maintain", "admin"]);
const GITHUB_ACTIONS_APP_ID = 15_368;

export const EVE_GITHUB_BOT_ACCOUNT_ID = 299_239_962;

// Numeric GitHub bot accounts for the installed Cursor, Codex Connector, and
// Eve Apps.
// This is used only for signed PR events, which lack performed_via_github_app.
export const APPROVED_PR_AUTOMATION_BOT_IDS: ReadonlySet<number> = new Set([
  206_951_365,
  199_175_422,
  EVE_GITHUB_BOT_ACCOUNT_ID,
]);

type GithubResponse = { body: unknown; status: number };

type GithubRequest = (input: {
  method: "GET";
  path: string;
}) => Promise<GithubResponse>;

export interface GithubActor {
  id: number;
  login: string;
  type: string;
}

const activeMembershipResponse = z.object({
  state: z.literal("active"),
  user: z.object({ id: z.number() }),
});

const collaboratorPermissionResponse = z.object({ permission: z.string() });

function approvedAppProof(
  appProof: GithubJsonValue | undefined,
  approvedAppIds: ReadonlySet<number> | undefined,
): boolean {
  if (!isGithubJsonObject(appProof)) {
    return false;
  }

  const { id, slug } = appProof;

  return (
    isNumber(id) &&
    approvedAppIds?.has(id) === true &&
    isString(slug) &&
    slug.length > 0
  );
}

function isNotFound(cause: unknown): boolean {
  return isObjectValue(cause) && "status" in cause && cause.status === 404;
}

export function approvedCommandAppIds(value: string | undefined): Set<number> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  );
}

export async function authorizeEveGithubActor(input: {
  actor: GithubActor;
  appProof?: GithubJsonValue;
  approvedAppIds?: ReadonlySet<number>;
  approvedBotAccountIds?: ReadonlySet<number>;
  onLookupError?: (cause: unknown) => void;
  request: GithubRequest;
}): Promise<boolean> {
  const { actor, request } = input;

  if (!Number.isSafeInteger(actor.id) || actor.id <= 0) {
    return false;
  }

  if (!/^[A-Za-z0-9-]+(?:\[bot\])?$/u.test(actor.login)) {
    return false;
  }

  if (actor.type === "Bot") {
    return (
      approvedAppProof(input.appProof, input.approvedAppIds) ||
      input.approvedBotAccountIds?.has(actor.id) === true
    );
  }

  if (actor.type !== "User") {
    return false;
  }

  try {
    const membership = await request({
      method: "GET",
      path: `/orgs/Asymmetric-al/memberships/${encodeURIComponent(actor.login)}`,
    });

    const member = activeMembershipResponse.safeParse(membership.body);

    if (
      membership.status !== 200 ||
      !member.success ||
      member.data.user.id !== actor.id
    ) {
      return false;
    }

    const permission = await request({
      method: "GET",
      path: `${CORE}/collaborators/${encodeURIComponent(actor.login)}/permission`,
    });

    const role = collaboratorPermissionResponse.safeParse(permission.body);

    return (
      permission.status === 200 &&
      role.success &&
      WRITE_ROLES.has(role.data.permission.toLowerCase())
    );
  } catch (error) {
    // An unavailable Members:read or Metadata:read API fails this command only.
    if (!isNotFound(error)) {
      input.onLookupError?.(error);
    }

    return false;
  }
}

export function authorizeEveGithubCheckSuite(input: {
  appId: unknown;
  appSlug: string | null;
  conclusion: string | null;
}): boolean {
  return (
    input.appId === GITHUB_ACTIONS_APP_ID &&
    input.appSlug === "github-actions" &&
    input.conclusion === "success"
  );
}
