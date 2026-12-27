import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import {
  asCaller,
  role,
  staff,
  uniqueEmail,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
} from "../issue-2681/postgres-result";

export type GuideText = {
  title: string;
  introduction: string;
  suggestions: { heading: string; advice: string }[];
};

const CALLS = {
  read_workspace_guide: ["p_tenant_id"],
  save_workspace_guide_draft: [
    "p_tenant_id",
    "p_draft",
    "p_expected_revision",
    "p_command_id",
  ],
  publish_workspace_guide: [
    "p_tenant_id",
    "p_expected_revision",
    "p_command_id",
    "p_correlation_id",
  ],
  disable_workspace_guide: [
    "p_tenant_id",
    "p_release_number",
    "p_command_id",
    "p_correlation_id",
  ],
  read_offered_starting_guide: ["p_tenant_id"],
} as const;

const guideCall = z.enum([
  "read_workspace_guide",
  "save_workspace_guide_draft",
  "publish_workspace_guide",
  "disable_workspace_guide",
  "read_offered_starting_guide",
]);

export const GUIDE_CALLS = guideCall.options;

export function guideSql(name: string) {
  const call = guideCall.parse(name);

  const args = CALLS[call].map(
    (key, index) =>
      `${key} => $${index + 1}${key === "p_draft" ? "::jsonb" : ""}`,
  );

  return `SELECT public.${call}(${args.join(", ")}) AS r`;
}

export function guideParams(name: string, args: JsonObject) {
  return CALLS[guideCall.parse(name)].map((key) => {
    const value = args[key] ?? null;

    return key === "p_draft" && value !== null ? JSON.stringify(value) : value;
  });
}

export async function callGuide(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject = {},
) {
  const answer = await asCaller(
    db,
    who,
    guideSql(name),
    guideParams(name, { p_tenant_id: who.tenant, ...args }),
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

export const text = (label: string, extra: Partial<GuideText> = {}) => ({
  title: `${label} title`,
  introduction: `${label} introduction`,
  suggestions: [
    { heading: `${label} first`, advice: `${label} advice one` },
    { heading: `${label} second`, advice: `${label} advice two` },
  ],
  ...extra,
});

export const save = async (
  db: Client,
  who: Staff,
  draft: JsonObject,
  expected: number,
  command: string = randomUUID(),
) =>
  await callGuide(db, who, "save_workspace_guide_draft", {
    p_draft: draft,
    p_expected_revision: expected,
    p_command_id: command,
  });

export const publish = async (
  db: Client,
  who: Staff,
  expected: number,
  command: string = randomUUID(),
) =>
  await callGuide(db, who, "publish_workspace_guide", {
    p_expected_revision: expected,
    p_command_id: command,
    p_correlation_id: randomUUID(),
  });

export const disable = async (
  db: Client,
  who: Staff,
  release: number,
  command: string = randomUUID(),
) =>
  await callGuide(db, who, "disable_workspace_guide", {
    p_release_number: release,
    p_command_id: command,
    p_correlation_id: randomUUID(),
  });

export const readStaff = async (db: Client, who: Staff) =>
  await callGuide(db, who, "read_workspace_guide");

export const readMissionary = async (db: Client, who: Staff) =>
  await callGuide(db, who, "read_offered_starting_guide");

export async function member(
  db: Client,
  tenant: string,
  kind: "missionary" | "donor",
): Promise<Staff> {
  await role(db, null);
  const user = randomUUID();
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [user, uniqueEmail(kind)],
  );

  const assignment = readRowId(
    (
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
         VALUES ($1, $2, $3::authz.membership_role, true) RETURNING id`,
        [user, tenant, kind],
      )
    ).rows[0],
  );

  return { user, assignment, tenant };
}

export async function guideOrg(db: Client) {
  await role(db, null);
  const tenant = randomUUID();
  await db.query(
    "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Guide org', $1::uuid::text)",
    [tenant],
  );

  return {
    tenant,
    curator: await staff(db, { tenant }, "admin"),
    colleague: await staff(db, { tenant }, "admin"),
    missionary: await member(db, tenant, "missionary"),
  };
}

export type GuideOrg = Awaited<ReturnType<typeof guideOrg>>;

export async function offered(db: Client, org: GuideOrg, label = "First") {
  await save(db, org.curator, text(label), 0);

  return await publish(db, org.curator, 1);
}

export async function stored(db: Client, tenant: string) {
  await role(db, null);

  const counts = readRow(
    (
      await db.query(
        `SELECT COALESCE((SELECT revision FROM public.workspace_guides WHERE tenant_id = $1), 0)::int AS revision,
                (SELECT count(*)::int FROM public.workspace_guide_releases WHERE tenant_id = $1) AS releases,
                (SELECT count(*)::int FROM public.workspace_guide_disables WHERE tenant_id = $1) AS disables,
                (SELECT count(*)::int FROM public.audit_logs WHERE tenant_id = $1) AS audits`,
        [tenant],
      )
    ).rows[0],
  );

  return {
    revision: readInteger(counts.revision),
    releases: readInteger(counts.releases),
    disables: readInteger(counts.disables),
    audits: readInteger(counts.audits),
  };
}

export async function auditsOf(db: Client, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT user_id, action, resource_type, resource_id, details
           FROM public.audit_logs WHERE tenant_id = $1 ORDER BY (details->>'revision')::int`,
        [tenant],
      )
    ).rows,
  );
}
