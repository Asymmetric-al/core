import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import sandboxDefinition from "../../../../packages/eve-runtime/agent/sandbox";
import { createEveBashTool } from "../../../../packages/eve-runtime/agent/tools/bash";
import { createEveWriteFileTool } from "../../../../packages/eve-runtime/agent/tools/write_file";
import {
  bindAdminSessionClient,
  clearBoundAdminSessionClientsForTest,
  registerGithubWorkerAdminClientProvider,
} from "../../../../packages/eve-runtime/src/session-client-registry";
import {
  sandboxSession,
  toolContext,
  unexpectedCapability,
} from "../../helpers/eve-sandbox";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  eveOrg,
  inTx,
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import { eveDatabase } from "./eve-database";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the Eve sandbox database",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);

describe.skipIf(!ADMIN_URL)(
  "Eve sandbox audit through the session and worker stores",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterEach(() => {
      registerGithubWorkerAdminClientProvider(null);
      clearBoundAdminSessionClientsForTest();
      vi.unstubAllEnvs();
    });

    afterAll(() => db.end());

    describe.each(["admin", "service"])("%s", (mode) => {
      it.each(["command", "write_file", "network_policy"])(
        "records each %s attempt and outcome in its session",
        (action) =>
          inTx(db, async () => {
            const tenant = await eveOrg(db, "sandbox");

            const operator =
              mode === "admin" ? await verifiedOperator(db, tenant) : null;

            await db.query(`UPDATE public.eve_governance_state
              SET release_enabled = true, emergency_off = false, policy_status = 'ready',
                  kill_switch_state = kill_switch_state ||
                    '{"all_automation":false,"active_runs":false,"sandbox_networking":false}'::jsonb
              WHERE id = 'global'`);
            const { refusals, respond } = eveDatabase(db, operator);
            const client = createFakeSupabaseClient(respond);

            const setPolicy = vi.fn(async () => undefined);
            const sandbox = sandboxSession(unexpectedCapability, setPolicy);

            const context = toolContext(
              action === "write_file" ? "write_file" : "bash",
              sandbox,
              operator
                ? {
                    authenticator: "asym-supabase-admin",
                    principalId: operator.user,
                    principalType: "user",
                    attributes: {
                      tenantId: tenant,
                      profileId: operator.user,
                      role: "admin",
                      membershipRoles: ["staff"],
                      tenantAdmin: "true",
                    },
                  }
                : undefined,
            );

            if (operator) {
              bindAdminSessionClient({
                client,
                sessionId: context.session.id,
                tenantId: tenant,
                userId: operator.user,
              });
            } else {
              vi.stubEnv("EVE_GITHUB_TENANT_ID", tenant);
              registerGithubWorkerAdminClientProvider(async () => client);
            }

            const execute = vi.fn(async () => ({ exitCode: 0 }));
            const bash = createEveBashTool(execute);
            const write = createEveWriteFileTool(execute);

            async function perform() {
              if (action === "command") {
                return bash.execute?.({ command: "git status" }, context);
              }

              if (action === "write_file") {
                return write.execute?.(
                  { filePath: "notes.txt", content: "test" },
                  context,
                );
              }

              return await sandboxDefinition.onSession?.({
                ctx: context,
                use: async () => sandbox,
              });
            }

            const network = action === "network_policy";
            await expect(perform()).resolves.toEqual(
              network ? undefined : { exitCode: 0 },
            );

            const effect = network ? setPolicy : execute;
            effect.mockRejectedValueOnce(new Error("Sandbox operation failed"));
            await expect(perform()).rejects.toThrow(
              network ? /networking/u : /operation failed/u,
            );
            expect(refusals).toEqual([]);

            expect(setPolicy.mock.calls).toEqual(
              action === "write_file" ? [] : [["allow-all"], ["allow-all"]],
            );
            expect(execute).toHaveBeenCalledTimes(network ? 0 : 2);

            const records = await db.query(
              `SELECT evidence_summary::jsonb ->> 'actionId' AS action_id,
                      evidence_summary::jsonb ->> 'sessionId' AS session_id,
                      run_id, identity_mode, action, array_agg(result ORDER BY result) AS results
                 FROM public.eve_audit_events WHERE tenant_id = $1
                GROUP BY 1,2,3,4,5 ORDER BY min(result)`,
              [tenant],
            );

            const ids = z
              .array(z.object({ action_id: z.uuid() }))
              .parse(records.rows);

            expect(new Set(ids.map((row) => row.action_id)).size).toBe(2);

            const pair = {
              session_id: context.session.id,
              run_id: null,
              identity_mode: mode,
              action: `sandbox.${action}`,
            };

            expect(records.rows).toMatchObject([
              { ...pair, results: ["failed", "started"] },
              { ...pair, results: ["started", "succeeded"] },
            ]);
          }),
      );
    });
  },
);
