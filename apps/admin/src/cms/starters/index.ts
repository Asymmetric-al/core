import { createHash } from "node:crypto";

import { PAGE_FAMILIES } from "../page-family";
import { readStarterContracts } from "../ports/service-port";
import { STARTER_SEEDS } from "./catalog";
import type { DocumentRule } from "../tenancy/tenant-scoped";
import type { StarterSeed } from "./catalog";
import type { PayloadRequest } from "payload";

export type PageStarter = StarterSeed & { version: number; digest: string };

export const PAGE_STARTERS: readonly PageStarter[] = Object.freeze(
  STARTER_SEEDS.map((starter) => {
    const version = 1;
    const layout = starter.layout();

    const digest = createHash("sha256")
      .update(
        JSON.stringify({
          family: starter.family,
          summary: starter.summary,
          layout,
        }),
      )
      .digest("hex");

    return Object.freeze({
      ...starter,
      version,
      digest,
      layout: () => structuredClone(layout),
    });
  }),
);

export async function availableStarterFamilies(
  payload: PayloadRequest["payload"],
) {
  const contracts = await readStarterContracts(payload);

  return PAGE_FAMILIES.filter(
    (family) =>
      family === "standard" || family === "article" || contracts[family],
  );
}

export function findPageStarter(key: string): PageStarter | null {
  return PAGE_STARTERS.find((starter) => starter.key === key) ?? null;
}

export const startingTemplateByRequest = new WeakMap<
  PayloadRequest,
  PageStarter
>();

export const validateStartingTemplate: DocumentRule = ({
  req,
  operation,
  merged,
  originalDoc,
}) => {
  if (operation !== "create" || originalDoc?.family !== undefined) {
    return [];
  }

  const { templateKey, templateVersion, templateDigest } = merged;

  if (
    [templateKey, templateVersion, templateDigest].every(
      (value) => value === null || value === undefined,
    )
  ) {
    return [];
  }

  const starter = startingTemplateByRequest.get(req);

  if (
    !starter ||
    starter.key !== templateKey ||
    starter.family !== merged.family ||
    starter.version !== templateVersion ||
    starter.digest !== templateDigest
  ) {
    return [
      {
        path: "templateKey",
        message: "Choose a current template for this kind of document.",
      },
    ];
  }

  return [];
};
