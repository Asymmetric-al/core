import { allowUnitLoopback } from "../../setup/unit-network.mjs";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

import { SESSION_PROFILE_FIELDS } from "@asym/auth/session-profile";
import {
  afterAll,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { z } from "zod";

import fixtures from "../../e2e/fixtures/tenant-people.json";

describe("tests/e2e/fixtures/supabase-stub.mjs", () => {
  let child: ChildProcess | null = null;
  let baseUrl = "";

  beforeAll(async () => {
    const script = fileURLToPath(
      new URL("../../e2e/fixtures/supabase-stub.mjs", import.meta.url),
    );

    const running = spawn(process.execPath, [script], {
      env: { ...process.env, SUPABASE_STUB_PORT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    child = running;
    baseUrl = await new Promise<string>((resolve, reject) => {
      let stdout = "";

      const timeout = setTimeout(
        () => reject(new Error("supabase-stub did not start in time")),
        5000,
      );

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timeout);
        running.stdout?.off("data", onData);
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
          running.stdout?.off("data", onData);
          running.off("exit", onExit);
          const address = match[1];

          if (address === undefined) {
            reject(new Error("supabase-stub did not provide its address"));
          } else {
            resolve(address);
          }
        }
      };

      running.stdout?.on("data", onData);
      running.once("exit", onExit);
    });
  });

  beforeEach(() => {
    allowUnitLoopback(baseUrl);
  });

  afterAll(async () => {
    const running = child;

    if (!running || running.exitCode !== null || running.signalCode !== null) {
      return;
    }

    const exited = new Promise<void>((resolve) => {
      running.once("exit", () => resolve());
    });

    running.kill();
    await exited;
  });

  async function signIn(userId: string): Promise<string> {
    const res = await fetch(`${baseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `${userId}@example.test`, password: "pw" }),
    });

    expect(res.status).toBe(200);

    const body = z
      .looseObject({ access_token: z.string() })
      .parse(await res.json());

    return body.access_token;
  }

  async function callStaffRpc(
    token: string | null,
    headers: Record<string, string> = {},
    websiteTenant?: string,
  ) {
    const reqHeaders = new Headers({
      "content-type": "application/json",
      ...headers,
    });

    if (token) {
      reqHeaders.set("authorization", `Bearer ${token}`);
    }

    const rpc = websiteTenant
      ? "web_studio_active_sites"
      : "current_tenant_shell";

    const res = await fetch(`${baseUrl}/rest/v1/rpc/${rpc}`, {
      method: "POST",
      headers: reqHeaders,
      body: websiteTenant
        ? JSON.stringify({ p_tenant_id: websiteTenant })
        : "{}",
    });

    const body: unknown = await res.json();

    return { status: res.status, body };
  }

  it("returns every session profile field for the signed-in missionary, including nullable fields", async () => {
    const { userId } = fixtures.people.missionary;
    const token = await signIn(userId);
    const select = SESSION_PROFILE_FIELDS.join(",");

    const response = await fetch(
      `${baseUrl}/rest/v1/profiles?select=${select}&user_id=eq.${userId}`,
      { headers: { authorization: `Bearer ${token}` } },
    );

    expect(response.status).toBe(200);

    const [profile] = z
      .tuple([z.looseObject({ user_id: z.literal(userId) })])
      .parse(await response.json());

    expect(Object.keys(profile)).toEqual(
      expect.arrayContaining([...SESSION_PROFILE_FIELDS]),
    );
  });

  it("returns only the seeded websites of the selected staff membership", async () => {
    const { demo, second } = fixtures.tenants;
    const { memberships, userId } = fixtures.people.twoTenants;
    const token = await signIn(userId);
    const first = memberships.find((row) => row.tenantId === demo);
    const other = memberships.find((row) => row.tenantId === second);
    assert.isDefined(first);
    assert.isDefined(other);

    const selection = {
      "x-asym-tenant": second,
      "x-asym-assignment": other.id,
    };

    await expect(callStaffRpc(token, selection, second)).resolves.toEqual({
      status: 200,
      body: [
        {
          id: "5b53f899-8988-6455-fb3d-bb9fe896184c",
          host: "harbor-light-mission.localhost",
        },
        { id: "fb579386-29aa-f665-03e5-84adfaaff133", host: null },
      ],
    });

    await expect(
      callStaffRpc(
        token,
        {
          "x-asym-tenant": demo,
          "x-asym-assignment": first.id,
        },
        demo,
      ),
    ).resolves.toEqual({
      status: 200,
      body: [
        {
          id: "ffbeafc8-f85f-a2c9-5493-d62f5003e3b8",
          host: "give-hope-demo.localhost",
        },
      ],
    });

    await expect(callStaffRpc(token, selection, demo)).resolves.toEqual({
      status: 200,
      body: null,
    });
    await expect(
      callStaffRpc(
        token,
        { ...selection, "x-asym-assignment": first.id },
        second,
      ),
    ).resolves.toEqual({ status: 200, body: null });
    await expect(callStaffRpc(null, selection, second)).resolves.toMatchObject({
      status: 403,
    });
  });

  it("current_tenant_shell answers only for an active staff selection matching x-asym-tenant and x-asym-assignment", async () => {
    const demoTenant = fixtures.tenants.demo;
    const secondTenant = fixtures.tenants.second;
    const adminToken = await signIn(fixtures.people.demoAdmin.userId);
    const twoRowsToken = await signIn(fixtures.people.twoRows.userId);
    const missionaryToken = await signIn(fixtures.people.missionary.userId);

    const membership = fixtures.people.demoAdmin.memberships[0];
    assert.isDefined(membership);

    const ok = await callStaffRpc(adminToken, {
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

    const wrongTenant = await callStaffRpc(adminToken, {
      "x-asym-tenant": secondTenant,
      "x-asym-assignment": membership1.id,
    });

    expect(wrongTenant).toEqual({ status: 200, body: [] });

    const noHeader = await callStaffRpc(adminToken);
    expect(noHeader).toEqual({ status: 200, body: [] });

    const ambiguous = await callStaffRpc(twoRowsToken, {
      "x-asym-tenant": demoTenant,
    });

    expect(ambiguous).toEqual({ status: 200, body: [] });

    const membership2 = fixtures.people.twoRows.memberships[0];
    assert.isDefined(membership2);

    const disambiguated = await callStaffRpc(twoRowsToken, {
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

    const nonStaff = await callStaffRpc(missionaryToken, {
      "x-asym-tenant": demoTenant,
      "x-asym-assignment": membership3.id,
    });

    expect(nonStaff).toEqual({ status: 200, body: [] });

    const anon = await callStaffRpc(null, { "x-asym-tenant": demoTenant });
    expect(anon.status).toBe(403);
  });
});
