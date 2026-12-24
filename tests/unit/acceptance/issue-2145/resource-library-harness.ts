import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { readInteger, readRow } from "../issue-2681/postgres-result";
import type { GuideOrg } from "../issue-2147/starting-guide-harness";

const CALLS = {
  read_workspace_resources: [
    "p_tenant_id",
    "p_search",
    "p_after_title",
    "p_after_id",
    "p_limit",
  ],
  read_workspace_resource: ["p_tenant_id", "p_resource_id"],
  save_workspace_resource_draft: [
    "p_tenant_id",
    "p_resource_id",
    "p_draft",
    "p_expected_revision",
    "p_command_id",
  ],
  publish_workspace_resource: [
    "p_tenant_id",
    "p_resource_id",
    "p_expected_revision",
    "p_accessible_confirmed",
    "p_sharing_confirmed",
    "p_command_id",
    "p_correlation_id",
  ],
  withdraw_workspace_resource: [
    "p_tenant_id",
    "p_resource_id",
    "p_command_id",
    "p_correlation_id",
  ],
  read_offered_resources: [
    "p_tenant_id",
    "p_search",
    "p_category",
    "p_after_title",
    "p_after_id",
    "p_limit",
  ],
  read_offered_resource: ["p_tenant_id", "p_resource_id"],
} as const;

const libraryCall = z.enum([
  "read_workspace_resources",
  "read_workspace_resource",
  "save_workspace_resource_draft",
  "publish_workspace_resource",
  "withdraw_workspace_resource",
  "read_offered_resources",
  "read_offered_resource",
]);

export const LIBRARY_CALLS = libraryCall.options;

export function librarySql(name: string) {
  const call = libraryCall.parse(name);

  const args = CALLS[call].map(
    (key, index) =>
      `${key} => $${index + 1}${key === "p_draft" ? "::jsonb" : ""}`,
  );

  return `SELECT public.${call}(${args.join(", ")}) AS r`;
}

export function libraryParams(name: string, args: JsonObject) {
  return CALLS[libraryCall.parse(name)].map((key) => {
    const value = args[key] ?? null;

    return key === "p_draft" && value !== null ? JSON.stringify(value) : value;
  });
}

export async function callLibrary(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject = {},
) {
  const answer = await asCaller(
    db,
    who,
    librarySql(name),
    libraryParams(name, { p_tenant_id: who.tenant, ...args }),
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

export type ResourceText = {
  title: string;
  description: string;
  link: string;
  category: string;
  language: string;
  format: string;
  size: string;
  audience: string[];
};

export const resource = (
  title: string,
  extra: Partial<ResourceText> = {},
): ResourceText => ({
  title,
  description: `${title}: when to use it`,
  link: "https://help.example.org/page?id=1#part",
  category: "Fundraising",
  language: "English",
  format: "Web page",
  size: "",
  audience: ["missionaries"],
  ...extra,
});

export const save = async (
  db: Client,
  who: Staff,
  id: string,
  draft: JsonObject,
  expected: number,
  command: string = randomUUID(),
) =>
  await callLibrary(db, who, "save_workspace_resource_draft", {
    p_resource_id: id,
    p_draft: draft,
    p_expected_revision: expected,
    p_command_id: command,
  });

export const publish = async (
  db: Client,
  who: Staff,
  id: string,
  expected: number,
  command: string = randomUUID(),
  extra: JsonObject = {},
) =>
  await callLibrary(db, who, "publish_workspace_resource", {
    p_resource_id: id,
    p_expected_revision: expected,
    p_accessible_confirmed: true,
    p_sharing_confirmed: true,
    p_command_id: command,
    p_correlation_id: randomUUID(),
    ...extra,
  });

export const withdraw = async (
  db: Client,
  who: Staff,
  id: string,
  command: string = randomUUID(),
) =>
  await callLibrary(db, who, "withdraw_workspace_resource", {
    p_resource_id: id,
    p_command_id: command,
    p_correlation_id: randomUUID(),
  });

export const readOne = async (db: Client, who: Staff, id: string) =>
  await callLibrary(db, who, "read_workspace_resource", { p_resource_id: id });

export const readAll = async (db: Client, who: Staff, args: JsonObject = {}) =>
  await callLibrary(db, who, "read_workspace_resources", args);

export const find = async (db: Client, who: Staff, args: JsonObject = {}) =>
  await callLibrary(db, who, "read_offered_resources", args);

export const open = async (db: Client, who: Staff, id: string) =>
  await callLibrary(db, who, "read_offered_resource", { p_resource_id: id });

export { guideOrg as libraryOrg } from "../issue-2147/starting-guide-harness";

export type LibraryOrg = GuideOrg;

export async function published(
  db: Client,
  org: LibraryOrg,
  title: string,
  extra: Partial<ResourceText> = {},
) {
  const id = randomUUID();
  await save(db, org.curator, id, resource(title, extra), 0);
  await publish(db, org.curator, id, 1);

  return id;
}

const page = z.object({
  offered: z.boolean(),
  resources: z.array(z.looseObject({ id: z.string(), title: z.string() })),
  categories: z.array(z.string()),
  total: z.number(),
  next: z.object({ title: z.string(), id: z.string() }).nullable(),
});

export async function offeredPage(
  db: Client,
  who: Staff,
  args: JsonObject = {},
) {
  const { offered, resources, categories, total, next } = page.parse(
    (await find(db, who, args)).data,
  );

  return {
    offered,
    categories,
    total,
    next,
    titles: resources.map(({ title }) => title),
  };
}

export async function stored(db: Client, tenant: string) {
  await role(db, null);

  const counts = readRow(
    (
      await db.query(
        `SELECT (SELECT COALESCE(sum(revision), 0)::int FROM public.workspace_resources WHERE tenant_id = $1) AS revisions,
                (SELECT count(*)::int FROM public.workspace_resource_publications WHERE tenant_id = $1) AS publications,
                (SELECT count(*)::int FROM public.workspace_resource_withdrawals WHERE tenant_id = $1) AS withdrawals,
                (SELECT count(*)::int FROM public.audit_logs WHERE tenant_id = $1) AS audits`,
        [tenant],
      )
    ).rows[0],
  );

  return {
    revisions: readInteger(counts.revisions),
    publications: readInteger(counts.publications),
    withdrawals: readInteger(counts.withdrawals),
    audits: readInteger(counts.audits),
  };
}
