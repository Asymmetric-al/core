import { randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import type { Database } from "@asym/database/types";

const api = process.env.N4_SIGN_IN_IT_URL ?? "";
const anon = process.env.N4_SIGN_IN_IT_ANON_KEY ?? "";
const service = process.env.N4_SIGN_IN_IT_SERVICE_KEY ?? "";
const database = process.env.N4_SIGN_IN_IT_DATABASE_URL ?? "";
const ready = Boolean(api && anon && service && database);

const required =
  process.env.N4_SIGN_IN_IT_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

test.runIf(required && !ready)(
  "requires the local provider and database in the stack job (fails, never skips)",
  () => expect(ready).toBe(true),
);

const refusal = z.object({ code: z.string() });

describe.skipIf(!ready)("donor account addresses at the Data API", () => {
  const db = new Client({ connectionString: database });
  const slug = `addr-${randomUUID().slice(0, 8)}`;
  const [open, suspended, closed] = [randomUUID(), randomUUID(), randomUUID()];
  const tenants = [open, suspended, closed];
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  let admin: ReturnType<typeof createClient<Database>>;
  let person: string | undefined;
  let signedIn = "";

  const get = async (
    path: string,
    token: string,
    headers: Record<string, string> = {},
  ) => {
    const response = await fetch(`${api}/rest/v1/${path}`, {
      headers: { apikey: anon, authorization: `Bearer ${token}`, ...headers },
    });

    const body: unknown = await response.json();

    return { status: response.status, body };
  };

  const resolve = (label: string, token = anon) =>
    get(
      `rpc/resolve_donor_account_name?p_label=${encodeURIComponent(label)}`,
      token,
    );

  beforeAll(async () => {
    admin = createClient<Database>(api, service, options);
    await db.connect();

    for (const [id, name, status] of [
      [open, "Open", "active"],
      [suspended, "Suspended", "suspended"],
      [closed, "Closed", "closed"],
    ] as const) {
      await db.query(
        "insert into public.tenants (id, name, slug, status) values ($1, $2, $3, $4)",
        [id, name, `${slug}-${status}`, status],
      );
    }

    const email = `donor-address-${randomUUID()}@example.test`;
    const password = randomBytes(24).toString("base64url");

    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });

    person = created.data.user?.id;

    const session = await createClient<Database>(
      api,
      anon,
      options,
    ).auth.signInWithPassword({ email, password });

    if (!session.data.session) {
      throw new Error("The signed-in caller of this run has no session.");
    }

    signedIn = session.data.session.access_token;
  });

  afterAll(async () => {
    if (person) {
      await admin.auth.admin.deleteUser(person);
    }

    await db.query("delete from public.tenants where id = any($1::uuid[])", [
      tenants,
    ]);
    await db.end();
  });

  it("answers an exact label with the organization, its name and its current label, and nothing else", async () => {
    await expect(resolve(`${slug}-active`)).resolves.toEqual({
      status: 200,
      body: [
        {
          tenant_id: open,
          display_name: "Open",
          current_label: `${slug}-active`,
        },
      ],
    });
    await expect(resolve(`${slug}-suspended`)).resolves.toEqual({
      status: 200,
      body: [
        {
          tenant_id: suspended,
          display_name: "Suspended",
          current_label: `${slug}-suspended`,
        },
      ],
    });
  });

  it.each([
    ["an unknown label", `${slug}-unknown`],
    ["a closed organization", `${slug}-closed`],
    ["the beginning of a label", slug],
    ["a wildcard", `${slug}%`],
    ["a wildcard for everything", "%"],
    ["a star", "*"],
    ["a single-character wildcard", `${slug}_active`],
    ["an upper-case label", `${slug}-active`.toUpperCase()],
    ["a label with a space", `${slug}-active `],
    ["an empty label", ""],
    ["an over-long label", "m".repeat(64)],
    ["a very long label", "m".repeat(4000)],
  ])("answers %s with the same empty list", async (_label, asked) => {
    await expect(resolve(asked)).resolves.toEqual({ status: 200, body: [] });
  });

  it("answers a visitor only, not a person who is signed in", async () => {
    const answer = await resolve(`${slug}-active`, signedIn);
    expect([401, 403]).toContain(answer.status);
    expect(refusal.parse(answer.body).code).toBe("42501");
  });

  it("gives nobody the table of labels", async () => {
    for (const token of [anon, signedIn]) {
      const named = await get("donor_account_names?select=*", token);
      expect(named.status).toBe(404);

      const inPrivate = await get("donor_account_names?select=*", token, {
        "accept-profile": "private",
      });

      expect(inPrivate.status).toBe(406);
    }
  });

  it("gives an organization's label to the server only", async () => {
    const path = `rpc/donor_account_label?p_tenant_id=${open}`;

    for (const token of [anon, signedIn]) {
      const answer = await get(path, token);
      expect([401, 403]).toContain(answer.status);
      expect(refusal.parse(answer.body).code).toBe("42501");
    }

    const { data, error } = await admin.rpc("donor_account_label", {
      p_tenant_id: open,
    });

    expect({ data, error }).toEqual({ data: `${slug}-active`, error: null });
  });
});
