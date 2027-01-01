import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { seedOwnDonorLogin } from "../../../packages/database/scripts/seed-demo-users";
import type { Database } from "../../../packages/database/types";

const TENANT = "00000000-0000-0000-0000-000000000001";
const SITE = "00000000-0000-4000-8000-00000000005e";
const EMAIL = "donor@example.test";
const OWN = `${"a".repeat(32)}@donor-login.invalid`;
const LOGIN = "00000000-0000-4000-8000-0000000000d1";

async function seededWith(rows: unknown[], site: string | null = SITE) {
  const calls: { call: string; body: unknown }[] = [];

  const client = createClient<Database>("http://127.0.0.1:54321", "fixture", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);
        calls.push({
          call: `${request.method} ${pathname}`,
          body: await request.json(),
        });

        if (pathname.endsWith("/organization_account_site")) {
          return Response.json(site);
        }

        return Response.json(
          pathname.startsWith("/rest/") ? rows : { id: LOGIN },
        );
      },
    },
  });

  const login = await seedOwnDonorLogin(client, {
    tenantId: TENANT,
    email: EMAIL,
    password: "demo-password",
  });

  return { login, calls };
}

const READ_SITE = {
  call: "POST /rest/v1/rpc/organization_account_site",
  body: { p_tenant_id: TENANT },
};

const RESERVE = {
  call: "POST /rest/v1/rpc/reserve_donor_login",
  body: { p_mailbox: EMAIL, p_site_id: SITE, p_link_selector: null },
};

const WRITTEN = {
  password: "demo-password",
  email_confirm: true,
  user_metadata: { role: "donor" },
};

describe("the demo donor's own login at the organization", () => {
  beforeEach(() => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "give.example.test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([undefined, "", " "])(
    "asks the database nothing while no zone is set (%j)",
    async (zone) => {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", zone);
      await expect(
        seededWith([{ login_address: OWN, user_id: null }]),
      ).resolves.toEqual({ login: null, calls: [] });
    },
  );

  it("is created at the reserved address, and updated once it exists", async () => {
    await expect(
      seededWith([{ login_address: OWN, user_id: null }]),
    ).resolves.toEqual({
      login: LOGIN,
      calls: [
        READ_SITE,
        RESERVE,
        {
          call: "POST /auth/v1/admin/users",
          body: { ...WRITTEN, email: OWN },
        },
      ],
    });

    await expect(
      seededWith([{ login_address: OWN, user_id: LOGIN }]),
    ).resolves.toEqual({
      login: LOGIN,
      calls: [
        READ_SITE,
        RESERVE,
        { call: `PUT /auth/v1/admin/users/${LOGIN}`, body: WRITTEN },
      ],
    });
  });

  it.each([
    ["the database has no zone yet", []],
    [
      "the shared login already has the donor account",
      [{ login_address: EMAIL, user_id: LOGIN }],
    ],
  ])("is not made while %s", async (_when, rows) => {
    await expect(seededWith(rows)).resolves.toEqual({
      login: null,
      calls: [READ_SITE, RESERVE],
    });
  });

  it("is not made at an organization without a Site", async () => {
    await expect(seededWith([], null)).resolves.toEqual({
      login: null,
      calls: [READ_SITE],
    });
  });
});
