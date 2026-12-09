import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import fixtures from "../../e2e/fixtures/tenant-people.json";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("no ephemeral port")));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

describe("tests/e2e/fixtures/supabase-stub.mjs current_tenant_shell RPC", () => {
  let child: ChildProcess | null = null;
  let baseUrl = "";

  beforeAll(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    const script = fileURLToPath(
      new URL("../../e2e/fixtures/supabase-stub.mjs", import.meta.url),
    );
    child = spawn(process.execPath, [script], {
      env: { ...process.env, SUPABASE_STUB_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("supabase-stub did not start in time")),
        5000,
      );
      child!.stdout?.on("data", (chunk) => {
        if (String(chunk).includes("listening on")) {
          clearTimeout(timeout);
          resolve();
        }
      });
      child!.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`supabase-stub exited early with code ${code}`));
      });
    });
  });

  afterAll(async () => {
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child!.once("exit", resolve));
    }
  });

  async function signIn(userId: string): Promise<string> {
    const res = await fetch(`${baseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `${userId}@example.test`, password: "pw" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { access_token: string };
    return body.access_token;
  }

  async function callShell(
    token: string | null,
    headers: Record<string, string> = {},
  ) {
    const reqHeaders: Record<string, string> = {
      "content-type": "application/json",
      ...headers,
    };
    if (token) reqHeaders.authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}/rest/v1/rpc/current_tenant_shell`, {
      method: "POST",
      headers: reqHeaders,
      body: "{}",
    });
    return { status: res.status, body: await res.json() };
  }

  it("answers only for an active staff selection matching x-asym-tenant and x-asym-assignment", async () => {
    const demoTenant = fixtures.tenants.demo;
    const secondTenant = fixtures.tenants.second;
    const adminToken = await signIn(fixtures.people.demoAdmin.userId);
    const twoRowsToken = await signIn(fixtures.people.twoRows.userId);
    const missionaryToken = await signIn(fixtures.people.missionary.userId);

    const ok = await callShell(adminToken, {
      "x-asym-tenant": demoTenant,
      "x-asym-assignment": fixtures.people.demoAdmin.memberships[0]!.id,
    });
    expect(ok).toEqual({
      status: 200,
      body: [
        {
          id: demoTenant,
          name: "GiveHope Demo Organization",
          slug: "givehope-demo-organization",
        },
      ],
    });

    const wrongTenant = await callShell(adminToken, {
      "x-asym-tenant": secondTenant,
      "x-asym-assignment": fixtures.people.demoAdmin.memberships[0]!.id,
    });
    expect(wrongTenant).toEqual({ status: 200, body: [] });

    const noHeader = await callShell(adminToken);
    expect(noHeader).toEqual({ status: 200, body: [] });

    const ambiguous = await callShell(twoRowsToken, {
      "x-asym-tenant": demoTenant,
    });
    expect(ambiguous).toEqual({ status: 200, body: [] });

    const disambiguated = await callShell(twoRowsToken, {
      "x-asym-tenant": demoTenant,
      "x-asym-assignment": fixtures.people.twoRows.memberships[0]!.id,
    });
    expect(disambiguated).toEqual({
      status: 200,
      body: [
        {
          id: demoTenant,
          name: "GiveHope Demo Organization",
          slug: "givehope-demo-organization",
        },
      ],
    });

    const nonStaff = await callShell(missionaryToken, {
      "x-asym-tenant": demoTenant,
      "x-asym-assignment": fixtures.people.missionary.memberships[0]!.id,
    });
    expect(nonStaff).toEqual({ status: 200, body: [] });

    const anon = await callShell(null, { "x-asym-tenant": demoTenant });
    expect(anon.status).toBe(403);
  });
});
