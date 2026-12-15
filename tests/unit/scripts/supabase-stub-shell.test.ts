import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterAll, assert, beforeAll, describe, expect, it } from "vitest";

import fixtures from "../../e2e/fixtures/tenant-people.json";

describe("tests/e2e/fixtures/supabase-stub.mjs current_tenant_shell RPC", () => {
  let child: ChildProcess | null = null;
  let baseUrl = "";

  beforeAll(async () => {
    const script = fileURLToPath(
      new URL("../../e2e/fixtures/supabase-stub.mjs", import.meta.url),
    );

    child = spawn(process.execPath, [script], {
      env: { ...process.env, SUPABASE_STUB_PORT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    baseUrl = await new Promise<string>((resolve, reject) => {
      let stdout = "";

      const timeout = setTimeout(
        () => reject(new Error("supabase-stub did not start in time")),
        5000,
      );

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timeout);
        child!.stdout?.off("data", onData);
        reject(
          new Error(
            `supabase-stub exited early with code ${code} signal ${signal}`,
          ),
        );
      };

      const onData = (chunk: Buffer | string) => {
        stdout += String(chunk);
        const match = /listening on (http:\/\/127\.0\.0\.1:(\d+))/.exec(stdout);

        if (match) {
          clearTimeout(timeout);
          child!.stdout?.off("data", onData);
          child!.off("exit", onExit);
          resolve(match[1]!);
        }
      };

      child!.stdout?.on("data", onData);
      child!.once("exit", onExit);
    });
  });

  afterAll(async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    const exited = new Promise<void>((resolve) => {
      child!.once("exit", () => resolve());
    });

    child.kill();
    await exited;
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

    if (token) {
      reqHeaders.authorization = `Bearer ${token}`;
    }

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

    const membership = fixtures.people.demoAdmin.memberships[0];
    assert.isDefined(membership);

    const ok = await callShell(adminToken, {
      "x-asym-tenant": demoTenant,
      "x-asym-assignment": membership.id,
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

    const membership1 = fixtures.people.demoAdmin.memberships[0];
    assert.isDefined(membership1);

    const wrongTenant = await callShell(adminToken, {
      "x-asym-tenant": secondTenant,
      "x-asym-assignment": membership1.id,
    });

    expect(wrongTenant).toEqual({ status: 200, body: [] });

    const noHeader = await callShell(adminToken);
    expect(noHeader).toEqual({ status: 200, body: [] });

    const ambiguous = await callShell(twoRowsToken, {
      "x-asym-tenant": demoTenant,
    });

    expect(ambiguous).toEqual({ status: 200, body: [] });

    const membership2 = fixtures.people.twoRows.memberships[0];
    assert.isDefined(membership2);

    const disambiguated = await callShell(twoRowsToken, {
      "x-asym-tenant": demoTenant,
      "x-asym-assignment": membership2.id,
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

    const membership3 = fixtures.people.missionary.memberships[0];
    assert.isDefined(membership3);

    const nonStaff = await callShell(missionaryToken, {
      "x-asym-tenant": demoTenant,
      "x-asym-assignment": membership3.id,
    });

    expect(nonStaff).toEqual({ status: 200, body: [] });

    const anon = await callShell(null, { "x-asym-tenant": demoTenant });
    expect(anon.status).toBe(403);
  });
});
