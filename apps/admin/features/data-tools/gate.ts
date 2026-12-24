import { projectValues } from "@asym/api/admin/imports-migration/data-tools-area";
import type { AreaDecision } from "@asym/api/admin/imports-migration/data-tools-area";
import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { cache } from "react";

import type { Metadata } from "next";

import type { ReadValues } from "./binding-types";
import { readHideValues } from "./hide-values";
import { openDataTools } from "./open-data-tools";
import type { OpenedDataTools } from "./open-data-tools";
import { readRequestCookie } from "./request-cookie";

import { requireAdminAccess } from "@/lib/admin-access";

export type PermittedDataTools = OpenedDataTools & {
  readonly decision: Extract<AreaDecision, { state: "open" }>;
};

export const readDataTools = cache(async () => {
  const { auth } = await requireAdminAccess("/data-tools");

  return await openDataTools(auth, readRequestCookie);
});

export function isPermitted(
  opened: OpenedDataTools | null,
): opened is PermittedDataTools {
  return opened?.decision.state === "open";
}

export const readFoundImport = cache(async (importId: string) => {
  const opened = await readDataTools();

  return isPermitted(opened)
    ? await opened.area.findImport(opened.subject, importId)
    : undefined;
});

export async function valuesReader({
  decision,
  subject,
}: PermittedDataTools): Promise<ReadValues> {
  const hidden = await readHideValues(subject);

  return async (need, read) =>
    await projectValues({ held: decision.held, hidden }, need, read);
}

export async function dataToolsTitle(label: string): Promise<Metadata> {
  return {
    title: isPermitted(await readDataTools())
      ? `${label} · ${DATA_TOOLS_WORDS.name}`
      : DATA_TOOLS_WORDS.name,
  };
}
