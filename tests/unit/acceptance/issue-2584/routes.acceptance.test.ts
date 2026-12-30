import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";

import { POST as download } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/download-results/route";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { answerRpc } from "../issue-2552/harness";
import { stage, turnOn } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { sheetIn } from "../issue-2567/after-confirm-scenarios";
import { knownPeople } from "../issue-2568/known-people";
import { importRun } from "../issue-2580/import-run";
import { csvIn, ORIGIN, rowsOfManifest } from "./file-parts";
import { sightsOf } from "./results-file";

test("#2584 the route gives the file with the person's own access and no values in a refusal", async () => {
  const world = memoryWorld(tenantId, "00000000-0000-4000-8000-000000000011", {
    assignmentId,
    userId,
  });

  await turnOn(world);

  const s = stage(world);
  sightsOf(s, knownPeople(s));
  s.permissions.grant(world.personOf(world.A), "export_records", { tenantId });

  const importId = await importRun(world, s).imported([{ first_name: "Ana" }]);
  let hidden = false;

  offlineCaller(async (url, request) =>
    url.pathname === "/rest/v1/field_policies"
      ? Response.json(rowsOfManifest())
      : await answerRpc(world.backend, { staffOf: tenantId }, request),
  );
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);

  const entries: unknown[] = [];
  const anyText: unknown = expect.any(String);

  const ask = async (form: string, more: JsonObject = {}) =>
    await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async () => await Promise.resolve(hidden),
        later: () => {},
      },
      async () =>
        await runWithOperationResources(
          {
            createAuditLogger: () => ({
              logExport: async (...entry) => {
                entries.push(entry);
                await Promise.resolve();
              },
            }),
            getAdminClient: () => {
              throw new Error("The file must use the request's access.");
            },
          },
          async () =>
            await download(
              new NextRequest(
                `http://localhost/api/admin/data-tools/imports/${importId}/download-results`,
                {
                  method: "POST",
                  headers: {
                    ...callerHeaders(),
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ planRevision: 1, form, ...more }),
                },
              ),
            ),
        ),
    );

  const headersOf = ({ headers }: Response) => [
    headers.get("content-type"),
    headers.get("content-disposition"),
    headers.get("cache-control"),
    headers.get("x-content-type-options"),
  ];

  const fileOf = async (answer: Response) =>
    Buffer.from(await answer.arrayBuffer());

  const expectRefusal = async (
    answer: Response,
    status: number,
    code: string,
  ) => {
    const text = await answer.text();

    expect(answer.status).toBe(status);
    expect(JSON.parse(text)).toMatchObject({ code });
    expect(text).not.toContain("Ana");
  };

  const csv = await ask("csv");
  expect(headersOf(csv)).toEqual([
    "text/csv; charset=utf-8",
    'attachment; filename="import-results.csv"',
    "private, no-store",
    "nosniff",
  ]);
  expect(csvIn(await fileOf(csv))[1]?.slice(0, 4)).toEqual([
    "2",
    "Added",
    "",
    "Ana",
  ]);

  const sheet = await ask("xlsx", { results: "added" });
  expect(headersOf(sheet)).toEqual([
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    'attachment; filename="import-results.xlsx"',
    "private, no-store",
    "nosniff",
  ]);
  expect(sheetIn(await fileOf(sheet))[1]?.slice(0, 4)).toEqual([
    "2",
    "Added",
    "",
    "Ana",
  ]);

  s.permissions.setBudget(async () => await Promise.resolve("step_up"));
  const asks = await ask("csv");
  expect(asks.headers.get("x-asym-fresh-proof")).toBe("required");
  await expectRefusal(asks, 403, "identity_check_needed");
  s.permissions.setBudget(async () => await Promise.resolve("within"));

  await expectRefusal(
    await ask("csv", { operationId: "b2f8d0f4-6d3c-4c37-9f9e-0a7f0b1f8a11" }),
    400,
    "request_refused",
  );

  hidden = true;
  await expectRefusal(await ask("csv"), 403, "access_refused");

  const entry = [
    "import_results_downloaded",
    "import",
    importId,
    { rowCount: 1, planRevision: 1, requestId: anyText },
  ];

  expect(entries).toEqual([entry, entry]);
});
