"use server";

import { reportPageLoadFailure } from "@asym/api/admin/imports-migration/page-failure";
import { notFound } from "next/navigation";

import { isPermitted, readDataTools, readFoundImport } from "./gate";
import { saveHideValues } from "./hide-values";

export async function requestDataToolsAccess(): Promise<void> {
  const opened = await readDataTools();

  if (
    opened === null ||
    (await opened.area.requestAccess(opened.subject)) === "absent"
  ) {
    notFound();
  }
}

export async function requestDataToolsManage() {
  const opened = await readDataTools();

  if (opened === null) {
    notFound();
  }

  const result = await opened.area.requestManageAccess(opened.subject);

  if (result === "absent") {
    notFound();
  }

  return result;
}

export async function setHideValues(hide: boolean): Promise<void> {
  const opened = await readDataTools();

  if (!isPermitted(opened)) {
    notFound();
  }

  await saveHideValues(opened.subject, hide);
}

export async function reportDataToolsPageFailure(
  importId?: string,
): Promise<void> {
  if (!isPermitted(await readDataTools())) {
    notFound();
  }

  const found =
    importId === undefined ? undefined : await readFoundImport(importId);

  reportPageLoadFailure(found?.id);
}
