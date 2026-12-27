import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { describe, expect, it } from "vitest";

import {
  registerSourceNamespace,
  staffNamespaceReader,
} from "../../../../packages/api/src/admin/imports-migration/source-namespaces";
import { clientOf } from "../issue-2552/harness";
import type { Backend } from "../issue-2552/harness";

const TENANT = randomUUID();
const ID = randomUUID();

const SOURCE = {
  sourceSystem: "sitestacker",
  installation: "main",
  mode: "live",
};

const ROW = {
  id: ID,
  tenant_id: TENANT,
  environment: "preview",
  source_system: "sitestacker",
  installation: "main",
  mode: "live",
};

const NAMESPACE = {
  tenantId: TENANT,
  environment: "preview",
  sourceSystem: "sitestacker",
  installation: "main",
  mode: "live",
};

function answering(answer: Awaited<ReturnType<Backend>>) {
  const asked: string[] = [];

  const client = clientOf(
    async (_caller, name) => {
      asked.push(name);

      return await Promise.resolve(answer);
    },
    { staffOf: TENANT },
  );

  return { asked, client };
}

const refused = (code: string) => ({ outcome: "refused", code });

describe("#2554 source namespace commands", () => {
  it("registers a source and reads it back", async () => {
    const made = answering({ data: { outcome: "registered", namespace: ROW } });
    const read = answering({ data: { outcome: "found", namespace: ROW } });

    await expect(
      registerSourceNamespace(made.client, TENANT, SOURCE),
    ).resolves.toEqual({
      outcome: "registered",
      id: ID,
      namespace: NAMESPACE,
    });
    await expect(
      staffNamespaceReader(read.client)(TENANT, ID),
    ).resolves.toEqual({ outcome: "found", namespace: NAMESPACE });
  });

  it.each<[string, Json]>([
    ["an organization in the request", { ...SOURCE, tenantId: randomUUID() }],
    ["an environment in the request", { ...SOURCE, environment: "production" }],
    ["an unknown mode", { ...SOURCE, mode: "practice" }],
    [
      "an email address as the installation",
      { ...SOURCE, installation: "a@b.org" },
    ],
    ["a source system in words", { ...SOURCE, sourceSystem: "Site Stacker" }],
  ])("refuses %s before it asks the database", async (_label, request) => {
    const { asked, client } = answering({ data: null });

    await expect(
      registerSourceNamespace(client, TENANT, request),
    ).resolves.toEqual(refused("request_refused"));
    expect(asked).toEqual([]);
  });

  it.each([
    ["42501", "access_refused"],
    ["PGRST301", "sign_in_needed"],
    ["22P02", "request_refused"],
    ["23514", "request_refused"],
    ["57014", "temporarily_unavailable"],
  ])("maps the database code %s to %s", async (code, outcome) => {
    const { client } = answering({ code });

    await expect(
      registerSourceNamespace(client, TENANT, SOURCE),
    ).resolves.toEqual(refused(outcome));
    await expect(staffNamespaceReader(client)(TENANT, ID)).resolves.toEqual(
      refused(outcome),
    );
  });

  it("refuses an answer it cannot read or that is about another organization", async () => {
    for (const data of [
      null,
      { outcome: "found" },
      { outcome: "found", namespace: { ...ROW, tenant_id: randomUUID() } },
    ]) {
      await expect(
        staffNamespaceReader(answering({ data }).client)(TENANT, ID),
      ).resolves.toEqual(refused("unexpected_failure"));
    }
  });
});
