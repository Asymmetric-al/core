import { randomUUID } from "node:crypto";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("AL-513 scheduled search access", () => {
  it.each(["true", "false", undefined])(
    "limits the worker to the search commands with the switch set to %s",
    async (value) => {
      const id = randomUUID();
      const origin = "https://schedule.example.test";
      const due = "/rest/v1/rpc/crm_duplicate_scans_due";
      const next = "/rest/v1/rpc/scan_crm_duplicates";
      const calls: string[] = [];
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", origin);
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-workflow-fixture");
      vi.stubEnv("CRM_DUPLICATE_SCAN_ENABLED", value);
      vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
        const url = new URL(input instanceof Request ? input.url : input);
        calls.push(url.pathname);

        if (url.origin !== origin || ![due, next].includes(url.pathname)) {
          throw new Error("Unexpected request");
        }

        return Response.json(
          url.pathname === due ? [{ scan_id: id }] : { busy: true },
        );
      });
      const { getAdminClient } = await import("@asym/database/supabase/admin");
      const { client } = getAdminClient();
      assert.isNotNull(client);
      const from = vi.spyOn(client, "from");

      const { runDuplicateScan } =
        await import("../../../../../packages/api/src/workflows/functions/duplicate-scan");

      const answer = await runDuplicateScan(
        async (_name, work) => await work(),
      );

      expect(answer).toMatchObject(
        value === "true" ? { busy: 1 } : { disabled: true },
      );
      expect(calls).toEqual(value === "true" ? [due, next] : []);
      expect(from).not.toHaveBeenCalled();
    },
  );
});
