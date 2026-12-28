import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, keepAs } from "./harness";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { readRow } from "../issue-2681/postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const CORE_DONOR = "donor.claim-after.example.test";
const CORE_STAFF = "staff.claim-after.example.test";
const secret = () => randomBytes(32).toString("base64url");

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest();

const hex = (bytes: Buffer) => `decode('${bytes.toString("hex")}', 'hex')`;
const LINKED = [{ r: { status: "linked" } }];
const REFUSED = [{ r: { status: "refused" } }];
const FUNCTION = "issue_account_claim_after_link";

type Held = { selector: string; landing: Buffer };

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-114: the link that finishes a new account also proves the claim of the same login, for the same address and organization",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Record<string, string> = {};
    const key = (k: string) => (id[k] ??= randomUUID());
    const act = keepAs(db, id);
    const mail = (k: string) => `claim-after-${key(k)}@example.test`;

    async function login(k: string) {
      await db.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
        [key(k), mail(k)],
      );
      await db.query("delete from authz.memberships where user_id = $1", [
        id[k],
      ]);
    }

    async function giverDonor(k: string, tenant: string, email: string) {
      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        id[tenant],
      ]);

      const { rows } = await db.query(
        `select private.insert_giver_donor(
                  $1::uuid, public.donor_party_for_insert($1::uuid, null, 'New giver', $2), 'New giver', $2, null) as d`,
        [id[tenant], email],
      );

      id[k] = readText(readColumn(rows[0], "d"));
      await db.query("select set_config('app.current_tenant_id', '', true)");
    }

    async function inCase(fn: () => Promise<void>) {
      await db.query("savepoint after_case");

      try {
        await login("U");
        await giverDonor("dU", "TA", mail("U"));
        await fn();
      } finally {
        await db.query("rollback to savepoint after_case");
      }
    }

    async function hold(
      over: Record<string, string> = {},
      user = "U",
      tenant = "TA",
    ): Promise<Held> {
      const held = { selector: secret(), landing: randomBytes(32) };

      const values = {
        tenant_id: `'${id[tenant]}'`,
        kind: "'registration'",
        surface: "'donor_account'",
        host: `'${CORE_DONOR}'`,
        name_generation: "0",
        recipient_user_id: `'${id[user]}'`,
        recipient_email_normalized: `'${mail(user)}'`,
        recipient_epoch: `private.login_link_epoch('${id[user]}')`,
        selector: `'${held.selector}'`,
        verifier_digest_version: "1",
        verifier_digest: hex(randomBytes(32)),
        seal_version: "3",
        sealed_credential: hex(randomBytes(64)),
        landing_digest: hex(held.landing),
        landing_expires_at: "clock_timestamp() + interval '10 minutes'",
        expires_at: "now() + interval '30 minutes'",
        status: "'redeemed'",
        redeemed_at: "now()",
        names_giving_history: "true",
        ...over,
      };

      await db.query(
        `insert into public.protected_action_links (${Object.keys(values).join(", ")}) values (${Object.values(values).join(", ")})`,
      );

      return held;
    }

    const OPENED = {
      status: "'opened'",
      seal_version: "null",
      sealed_credential: "null",
      opened_at: "now()",
    };

    const inOrg = (user: string, tenant: string) => ({
      sub: user,
      headers: { "x-asym-tenant": readText(id[tenant]) },
    });

    const start = (user = "U", tenant = "TA") =>
      act(
        "authenticated",
        inOrg(user, tenant),
        `select public.start_account_claim('${id[tenant]}') as r`,
      );

    const redeem = async (token: string, user = "U", tenant = "TA") =>
      (
        await act(
          "authenticated",
          inOrg(user, tenant),
          `select public.redeem_account_claim('${id[tenant]}', '${token}') as r`,
        )
      ).rows;

    async function issue(
      held: Held,
      {
        user = "U",
        generation = 0,
        landing = held.landing,
        role = "service_role",
      } = {},
    ) {
      const token = secret();

      const out = await act(
        role,
        {},
        `select public.${FUNCTION}('${held.selector}', ${hex(landing)}, ${generation}, '${id[user]}', ${hex(sha256(token))}) as r`,
      );

      return {
        token,
        code: out.code,
        issued:
          out.code === null
            ? readRow(readRow(out.rows[0]).r).issued
            : undefined,
      };
    }

    const tokens = async () =>
      (
        await db.query(
          "select 1 from public.account_claim_requests where tenant_id in ($1, $2) and token_sha256 is not null",
          [id.TA, id.TB],
        )
      ).rowCount;

    const linked = async (user = "U", tenant = "TA") =>
      (
        await db.query(
          `select d.id from public.account_links al
             join public.donors d on d.tenant_id = al.tenant_id and d.party_id = al.party_id
            where al.tenant_id = $1 and al.user_id = $2`,
          [id[tenant], id[user]],
        )
      ).rows.map((row) => readText(readColumn(row, "id")));

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");

      for (const t of ["TA", "TB"]) {
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'claim after', 'claim-after-' || $1::text)",
          [key(t)],
        );
        await db.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'E', 'US', 'usd', 'E')",
          [id[t]],
        );
      }

      await db.query(
        "insert into private.core_surface_hosts (surface, host) values ('donor_account', $1), ('staff', $2) on conflict (surface) do update set host = excluded.host",
        [CORE_DONOR, CORE_STAFF],
      );
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    it("links the login's record with the one link, and leaves the link as it was", () =>
      inCase(async () => {
        const held = await hold();
        await start();
        const issued = await issue(held);
        expect(issued).toMatchObject({ code: null, issued: true });
        await expect(redeem(issued.token)).resolves.toEqual(LINKED);
        await expect(linked()).resolves.toEqual([id.dU]);

        const { rows } = await db.query(
          "select status, seal_version, opened_at from public.protected_action_links where selector = $1",
          [held.selector],
        );

        expect(rows).toEqual([
          { status: "redeemed", seal_version: 3, opened_at: null },
        ]);
      }));

    it("serves a retry whose link an earlier try has opened, and one whose earlier token was lost", () =>
      inCase(async () => {
        const held = await hold(OPENED);
        await start();
        const lost = await issue(held);
        expect(lost.issued).toBe(true);
        expect((await issue(held)).issued).toBe(false);

        await start();
        const again = await issue(held);
        expect(again.issued).toBe(true);
        await expect(redeem(lost.token)).resolves.toEqual(REFUSED);
        await expect(redeem(again.token)).resolves.toEqual(LINKED);
        await expect(linked()).resolves.toEqual([id.dU]);
      }));

    it("issues nothing when no claim is open for the login", () =>
      inCase(async () => {
        const held = await hold();
        expect((await issue(held)).issued).toBe(false);
        await expect(tokens()).resolves.toBe(0);
      }));

    it.each([
      ["a used link", { ...OPENED, status: "'landed'", landed_at: "now()" }],
      ["a replaced link", { ...OPENED, status: "'replaced'" }],
      [
        "a link not yet pressed",
        {
          status: "'issued'",
          seal_version: "1",
          redeemed_at: "null",
        },
      ],
      ["a pressed link without its landing seal", { seal_version: "1" }],
      ["a link of another kind", { kind: "'recovery'" }],
      [
        "a link whose mail named the account alone",
        { names_giving_history: "false" },
      ],
      [
        "a link for another surface",
        { surface: "'staff'", host: `'${CORE_STAFF}'` },
      ],
      ["a link on another host", { host: "'other.example.test'" }],
      ["a link of another generation", { name_generation: "1" }],
      [
        "a landing that has ended",
        { landing_expires_at: "clock_timestamp() - interval '1 second'" },
      ],
      ["a link from before the login's last change", { recipient_epoch: "-1" }],
      [
        "a link to another address",
        { recipient_email_normalized: "'someone.else@example.test'" },
      ],
    ])("issues nothing for %s", (_label, over) =>
      inCase(async () => {
        const held = await hold(over);
        await start();
        await expect(issue(held)).resolves.toMatchObject({
          code: null,
          issued: false,
        });
        await expect(tokens()).resolves.toBe(0);

        await db.query(
          "update public.protected_action_links set status = 'replaced', sealed_credential = null, seal_version = null where selector = $1",
          [held.selector],
        );

        const good = await hold();
        expect((await issue(good)).issued).toBe(true);
      }),
    );

    it("issues nothing for an unknown link, a wrong landing key, a wrong generation or another login", () =>
      inCase(async () => {
        await login("V");
        await giverDonor("dV", "TA", mail("V"));
        const held = await hold();
        await start();
        await start("V");

        const refusals = [
          await issue({ ...held, selector: secret() }),
          await issue(held, { landing: randomBytes(32) }),
          await issue(held, { generation: 1 }),
          await issue(held, { user: "V" }),
        ];

        expect(refusals.map((answer) => answer.issued)).toEqual([
          false,
          false,
          false,
          false,
        ]);
        await expect(tokens()).resolves.toBe(0);
        expect((await issue(held)).issued).toBe(true);
      }));

    const SITE_LINK = "issue_site_protected_link";
    const REGISTRATION_LINK = "issue_registration_link";

    async function mailed(command: string, user: string) {
      const { rows } = await db.query(
        "insert into public.sites (tenant_id, name) values ($1, 'Site') returning id",
        [id.TA],
      );

      const site = readText(readColumn(rows[0], "id"));
      const selector = secret();

      const link = `p_recipient_user_id => '${id[user]}', p_recipient_email => '${mail(user)}', p_selector => '${selector}', p_verifier_digest => ${hex(randomBytes(32))}, p_sealed_credential => ${hex(randomBytes(64))}, p_lifetime_seconds => 1800`;

      const kind =
        command === SITE_LINK
          ? "p_surface => 'donor_account', p_kind => 'registration', "
          : "";

      const out = await act(
        "service_role",
        {},
        `select public.${command}(p_site_id => '${site}', ${kind}${link}) as r`,
      );

      expect(out.code, out.message).toBeNull();

      const named = await act(
        "service_role",
        {},
        `select public.link_names_giving_history('${selector}') as r`,
      );

      return {
        selector,
        answer: readRow(readRow(out.rows[0]).r),
        named: readRow(named.rows[0]).r,
      };
    }

    async function unconfirmedLogin(
      k: string,
      names: Record<string, string> = {},
    ) {
      await db.query(
        "insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)",
        [key(k), mail(k), JSON.stringify(names)],
      );
    }

    async function finishFromMail(selector: string, user: string) {
      const landing = randomBytes(32);
      await db.query(
        "update auth.users set email_confirmed_at = now() where id = $1",
        [id[user]],
      );
      await db.query(
        `update public.protected_action_links
            set status = 'redeemed', redeemed_at = now(), seal_version = 3, landing_digest = $2,
                landing_expires_at = clock_timestamp() + interval '10 minutes'
          where selector = $1`,
        [selector, landing],
      );
      await start(user);

      return await issue({ selector, landing }, { user });
    }

    it("records on the link that its mail named both purposes only when the new command issues it, and answers as the older command does", () =>
      inCase(async () => {
        await unconfirmedLogin("W");
        await giverDonor("dW", "TA", mail("W"));
        const older = await mailed(SITE_LINK, "W");
        expect(older).toMatchObject({
          answer: { issued: true, host: CORE_DONOR },
          named: false,
        });
        await db.query("savepoint older_link");
        expect((await finishFromMail(older.selector, "W")).issued).toBe(false);
        await expect(tokens()).resolves.toBe(0);
        await db.query("rollback to savepoint older_link");

        const newer = await mailed(REGISTRATION_LINK, "W");
        expect(newer.named).toBe(true);
        expect(Object.keys(newer.answer).toSorted()).toEqual(
          Object.keys(older.answer).toSorted(),
        );
        const finished = await finishFromMail(newer.selector, "W");
        expect(finished.issued).toBe(true);
        await expect(redeem(finished.token, "W")).resolves.toEqual(LINKED);
      }));

    it("issues no registration link to a confirmed login, and knows nothing of an unknown link", () =>
      inCase(async () => {
        await expect(mailed(REGISTRATION_LINK, "U")).resolves.toMatchObject({
          answer: { issued: false },
          named: false,
        });
      }));

    const EARLIER = {
      first_name: "Earlier",
      last_name: "Name",
      full_name: "Earlier Name",
    };

    const NO_NAMES = {
      first_name: null,
      last_name: null,
      full_name: null,
      display_name: null,
      avatar_url: null,
    };

    const profile = async (user: string) => {
      const { rows } = await db.query<Record<string, string | null>>(
        "select first_name, last_name, full_name, display_name, avatar_url from public.profiles where user_id = $1",
        [id[user]],
      );

      return rows[0];
    };

    const clearNames = (user: string, role = "service_role") =>
      act(
        role,
        {},
        `select public.clear_unconfirmed_login_names('${id[user]}')`,
      );

    it("shows staff and the donor's own Settings no name from an earlier unfinished sign-up", () =>
      inCase(async () => {
        await unconfirmedLogin("W", EARLIER);
        await giverDonor("dW", "TA", mail("W"));
        await db.query(
          "update public.profiles set display_name = 'Earlier Display', avatar_url = 'earlier.png' where user_id = $1",
          [id.W],
        );
        await expect(profile("W")).resolves.toMatchObject(EARLIER);
        expect((await clearNames("W")).code).toBeNull();

        const { selector } = await mailed(REGISTRATION_LINK, "W");
        const finished = await finishFromMail(selector, "W");
        await expect(redeem(finished.token, "W")).resolves.toEqual(LINKED);
        await expect(profile("W")).resolves.toEqual(NO_NAMES);

        await login("S");
        await db.query(
          "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active) values ($1, $2, 'staff', 'finance', true)",
          [id.S, id.TA],
        );

        const directory = await act(
          "authenticated",
          inOrg("S", "TA"),
          `select display_name from public.tenant_member_directory('${id.TA}') where user_id = '${id.W}'`,
        );

        expect(directory).toMatchObject({
          code: null,
          rows: [{ display_name: null }],
        });
      }));

    it("never changes the names of a confirmed login or of another one, and only the service key may ask", () =>
      inCase(async () => {
        await unconfirmedLogin("W", EARLIER);
        await unconfirmedLogin("V", EARLIER);
        await db.query(
          "update auth.users set email_confirmed_at = now() where id = $1",
          [id.V],
        );
        expect((await clearNames("V")).code).toBeNull();
        await expect(profile("V")).resolves.toMatchObject(EARLIER);
        await expect(profile("W")).resolves.toMatchObject(EARLIER);

        for (const role of ["anon", "authenticated"]) {
          expect((await clearNames("W", role)).code, role).toBe("42501");
        }

        await expect(profile("W")).resolves.toMatchObject(EARLIER);
      }));

    it("keeps to the link's own organization", () =>
      inCase(async () => {
        await giverDonor("dUB", "TB", mail("U"));
        const held = await hold({}, "U", "TB");
        await start("U", "TA");
        expect((await issue(held)).issued).toBe(false);
        await expect(tokens()).resolves.toBe(0);

        await start("U", "TB");
        const issued = await issue(held);
        expect(issued.issued).toBe(true);
        await expect(redeem(issued.token, "U", "TA")).resolves.toEqual(REFUSED);
        await expect(redeem(issued.token, "U", "TB")).resolves.toEqual(LINKED);
        await expect(linked("U", "TA")).resolves.toEqual([]);
        await expect(linked("U", "TB")).resolves.toEqual([id.dUB]);
      }));

    it("gives a token that only the same login can use", () =>
      inCase(async () => {
        await login("V");
        const held = await hold();
        await start();
        const issued = await issue(held);
        await expect(redeem(issued.token, "V")).resolves.toEqual(REFUSED);
        await expect(linked("V")).resolves.toEqual([]);
        await expect(redeem(issued.token)).resolves.toEqual(LINKED);
      }));

    it("runs for the service key alone", () =>
      inCase(async () => {
        const held = await hold();
        await start();

        for (const role of ["anon", "authenticated"]) {
          expect((await issue(held, { role })).code, role).toBe("42501");
        }

        const { rows } = await db.query(
          `select format('%s.%s(%s)', p.pronamespace::regnamespace, p.proname, oidvectortypes(p.proargtypes)) as fn,
                  array_agg(a.grantee::regrole::text order by a.grantee::regrole::text) as executes
             from pg_proc p, lateral aclexplode(p.proacl) a
            where p.proname = $1 and a.privilege_type = 'EXECUTE'
            group by p.oid order by 1`,
          [FUNCTION],
        );

        expect(rows).toEqual([
          {
            fn: `public.${FUNCTION}(text, bytea, bigint, uuid, bytea)`,
            executes: ["postgres", "service_role"],
          },
          {
            fn: `tenant_guard.${FUNCTION}(uuid, text, bytea, bigint, uuid, bytea)`,
            executes: ["service_role", "tenant_guard"],
          },
        ]);
      }));
  },
);
