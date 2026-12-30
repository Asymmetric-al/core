import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  said,
} from "./n5-2-signed-in-checkout-harness";
import { asCaller, endClean } from "../issue-2681/wp8a-rest1-harness";
import { openMailReplay } from "../issue-2681/wp8b-mail-migration-replay";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const SHARED = "donor.links.example.test";
const STAFF = "staff.links.example.test";
const ZONE = "give.links.example.test";
const SECONDS = 1800;

const answerRow = z.object({ r: z.unknown() });
const statusAnswer = z.object({ status: z.string() });

const issuedAnswer = z.object({
  issued: z.boolean(),
  host: z.string().optional(),
  deliver_new: z.boolean().optional(),
});

const secret = () => randomBytes(32).toString("base64url");
const unique = (word: string) => `${word}-${randomUUID().slice(0, 8)}`;

type Login = { id: string; email: string };

type Organization = { id: string; label: string; earlier: string };

type Held = { selector: string; verifier: Buffer; landing: Buffer };

type State = "issued" | "redeemed" | "sealed" | "opened" | "change";

const STATES: Record<State, { status: string; seal: number | null }> = {
  issued: { status: "issued", seal: 1 },
  redeemed: { status: "redeemed", seal: null },
  sealed: { status: "redeemed", seal: 2 },
  opened: { status: "opened", seal: null },
  change: { status: "redeemed", seal: 2 },
};

type Guard = {
  name: string;
  state: State;
  answers: string;
  params: (held: Held, who: Login) => unknown[];
};

const KEY = (held: Held) => [held.selector, "donor_account", held.landing, 0];

const GUARDS: Guard[] = [
  {
    name: "press_protected_link",
    state: "issued",
    answers: "sealable",
    params: ({ selector, verifier }) => [
      selector,
      "donor_account",
      verifier,
      0,
      null,
      randomBytes(32),
      null,
    ],
  },
  {
    name: "redeem_protected_link",
    state: "issued",
    answers: "redeemed",
    params: ({ selector, verifier }) => [
      selector,
      "donor_account",
      verifier,
      0,
      null,
      randomBytes(32),
    ],
  },
  {
    name: "read_protected_landing",
    state: "sealed",
    answers: "live",
    params: KEY,
  },
  {
    name: "seal_protected_landing",
    state: "redeemed",
    answers: "sealed",
    params: (held) => [...KEY(held), randomBytes(64)],
  },
  {
    name: "open_protected_landing",
    state: "sealed",
    answers: "sealed",
    params: (held) => [...KEY(held), "recovery"],
  },
  {
    name: "stash_protected_landing_session",
    state: "sealed",
    answers: "stashed",
    params: (held, who) => [...KEY(held), "recovery", who.id, randomBytes(64)],
  },
  {
    name: "confirm_protected_landing",
    state: "sealed",
    answers: "opened",
    params: (held, who) => [...KEY(held), "recovery", who.id],
  },
  {
    name: "consume_protected_landing",
    state: "opened",
    answers: "landed",
    params: (held, who) => [...KEY(held), "recovery", who.id],
  },
];

describe.skipIf(!ADMIN_URL)(
  "a donor's mail leads to the address of their own organization (AL-2671, FR-59, FR-87)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(() => endClean(db));

    const setZone = (zone: string | null) =>
      db.query(
        "UPDATE private.core_surface_hosts SET account_zone = $1 WHERE surface = 'donor_account'",
        [zone],
      );

    const setStatus = (tenant: string, status: string) =>
      db.query("UPDATE public.tenants SET status = $2 WHERE id = $1", [
        tenant,
        status,
      ]);

    async function organization(word: string): Promise<Organization> {
      const id = randomUUID();
      const earlier = unique(`${word}-before`);
      const label = unique(word);

      await db.query(
        "INSERT INTO public.tenants (id, name, slug) VALUES ($1, $2, $3)",
        [id, word, earlier],
      );
      await db.query(
        "UPDATE private.donor_account_names SET is_current = false WHERE tenant_id = $1",
        [id],
      );
      await db.query(
        "INSERT INTO private.donor_account_names (label, tenant_id) VALUES ($1, $2)",
        [label, id],
      );

      return { id, label, earlier };
    }

    async function login(): Promise<Login> {
      const id = randomUUID();
      const email = `links-${id}@example.test`;

      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [id, email],
      );
      await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [id]);

      return { id, email };
    }

    async function join(who: Login, tenant: string, as = "donor") {
      const { rows } = await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role)
         VALUES ($1, $2, $3::authz.membership_role,
                 CASE WHEN $3 = 'staff' THEN 'development'::authz.staff_role END)
         RETURNING id`,
        [who.id, tenant, as],
      );

      return z.tuple([z.object({ id: z.string() })]).parse(rows)[0].id;
    }

    async function setting() {
      await db.query(
        `INSERT INTO private.core_surface_hosts (surface, host) VALUES ('donor_account', $1), ('staff', $2)
         ON CONFLICT (surface) DO UPDATE SET host = excluded.host`,
        [SHARED, STAFF],
      );
      await setZone(ZONE);

      const A = await organization("first");
      const B = await organization("second");
      const who = await login();

      return {
        A,
        B,
        who,
        atA: await join(who, A.id),
        atB: await join(who, B.id),
      };
    }

    async function ask(name: string, params: unknown[], as = "service_role") {
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, as);

      const answer = await attempt(
        db,
        `SELECT public.${name}(${params.map((_, i) => `$${i + 1}`).join(", ")}) AS r`,
        params,
      );

      await role(db, null);

      return answer.ok
        ? z.tuple([answerRow]).parse(answer.rows)[0].r
        : said(answer);
    }

    async function hold(
      tenant: string,
      who: Login,
      host: string,
      state: State,
      kind = "recovery",
    ): Promise<Held> {
      const held = {
        selector: secret(),
        verifier: randomBytes(32),
        landing: randomBytes(32),
      };

      const { status, seal } = STATES[state];
      const landed = status !== "issued";

      await db.query(
        `INSERT INTO public.protected_action_links
           (tenant_id, kind, surface, host, name_generation, recipient_user_id, recipient_email_normalized,
            recipient_epoch, selector, verifier_digest_version, verifier_digest, seal_version, sealed_credential,
            landing_digest, landing_expires_at, expires_at, status)
         VALUES ($1, $2, 'donor_account', $3, 0, $4, $5, private.login_link_epoch($4), $6, 1, $7, $8, $9,
                 $10, CASE WHEN $10::bytea IS NOT NULL THEN clock_timestamp() + interval '10 minutes' END,
                 now() + interval '30 minutes', $11)`,
        [
          tenant,
          kind,
          host,
          who.id,
          who.email,
          held.selector,
          held.verifier,
          seal,
          seal === null ? null : randomBytes(64),
          landed ? held.landing : null,
          status,
        ],
      );

      return held;
    }

    async function recovery(membership: string, who: Login) {
      const selector = secret();
      const verifier = randomBytes(32);

      const answer = issuedAnswer.parse(
        await ask("issue_membership_protected_link", [
          membership,
          "donor_account",
          "recovery",
          who.id,
          who.email,
          selector,
          verifier,
          randomBytes(64),
          SECONDS,
        ]),
      );

      return { selector, verifier, answer };
    }

    const press = async (link: { selector: string; verifier: Buffer }) =>
      statusAnswer.parse(
        await ask("press_protected_link", [
          link.selector,
          "donor_account",
          link.verifier,
          0,
          null,
          randomBytes(32),
          randomBytes(64),
        ]),
      ).status;

    async function origins(selector: string) {
      await role(db, "service_role");

      const { rows } = await db.query(
        "SELECT tenant_id, host FROM public.protected_link_origin($1)",
        [selector],
      );

      await role(db, null);

      return z.array(z.unknown()).parse(rows);
    }

    const answersWith = async (guard: Guard, held: Held, who: Login) =>
      statusAnswer.parse(await ask(guard.name, guard.params(held, who))).status;

    it("mails the shared address while no zone is written, and the organization's own once one is", () =>
      inTx(db, async () => {
        const { A, B, who, atA, atB } = await setting();
        await setZone(null);
        expect((await recovery(atA, who)).answer.host).toBe(SHARED);
        await setZone(ZONE);
        expect((await recovery(atA, who)).answer.host).toBe(
          `${A.label}.${ZONE}`,
        );
        expect((await recovery(atB, who)).answer.host).toBe(
          `${B.label}.${ZONE}`,
        );
      }));

    it("keeps the address of staff mails", () =>
      inTx(db, async () => {
        const { A } = await setting();
        const colleague = await login();
        const membership = await join(colleague, A.id, "staff");

        const answer = await ask("issue_membership_protected_link", [
          membership,
          "staff",
          "recovery",
          colleague.id,
          colleague.email,
          secret(),
          randomBytes(32),
          randomBytes(64),
          SECONDS,
        ]);

        expect(issuedAnswer.parse(answer).host).toBe(STAFF);
      }));

    it("still opens a link that was mailed before the zone was written, and one from before the organization's label changed", () =>
      inTx(db, async () => {
        const { A, who, atA } = await setting();
        await setZone(null);
        const old = await recovery(atA, who);
        await setZone(ZONE);
        await expect(origins(old.selector)).resolves.toEqual([
          { tenant_id: A.id, host: SHARED },
        ]);
        await expect(press(old)).resolves.toBe("redeemed");

        const earlier = await recovery(atA, who);
        const label = unique("renamed");
        await db.query(
          "UPDATE private.donor_account_names SET is_current = false WHERE tenant_id = $1",
          [A.id],
        );
        await db.query(
          "INSERT INTO private.donor_account_names (label, tenant_id) VALUES ($1, $2)",
          [label, A.id],
        );
        await expect(press(earlier)).resolves.toBe("redeemed");
        expect((await recovery(atA, who)).answer.host).toBe(`${label}.${ZONE}`);
      }));

    it.each(GUARDS)(
      "$name admits the shared address and the organization's own, and no other",
      (guard) =>
        inTx(db, async () => {
          const { A, B, who } = await setting();

          const at = async (host: string) => {
            await db.query("SAVEPOINT link");

            const held = await hold(A.id, who, host, guard.state);
            const answer = await answersWith(guard, held, who);
            await db.query("ROLLBACK TO SAVEPOINT link");

            return answer;
          };

          await expect(at(SHARED), "an old link").resolves.toBe(guard.answers);
          await expect(at(`${A.label}.${ZONE}`), "a new link").resolves.toBe(
            guard.answers,
          );
          await expect(
            at(`${A.earlier}.${ZONE}`),
            "an earlier label",
          ).resolves.toBe(guard.answers);
          await expect(
            at(`${B.label}.${ZONE}`),
            "another organization's address",
          ).resolves.toBe("refused");
          await expect(
            at(`${A.label}.other.example.test`),
            "another zone",
          ).resolves.toBe("refused");
          await expect(at(ZONE), "the zone itself").resolves.toBe("refused");

          await setZone(null);
          await expect(at(SHARED), "no zone, an old link").resolves.toBe(
            guard.answers,
          );
          await expect(
            at(`${A.label}.${ZONE}`),
            "no zone, a new link",
          ).resolves.toBe("refused");
        }),
    );

    it("tells the app where a link was issued only for an admitted address", () =>
      inTx(db, async () => {
        const { A, B, who } = await setting();

        const at = async (host: string) => {
          await db.query("SAVEPOINT link");
          const { selector } = await hold(A.id, who, host, "issued");
          const rows = await origins(selector);
          await db.query("ROLLBACK TO SAVEPOINT link");

          return z.array(z.unknown()).parse(rows);
        };

        for (const host of [
          SHARED,
          `${A.label}.${ZONE}`,
          `${A.earlier}.${ZONE}`,
        ]) {
          await expect(at(host)).resolves.toEqual([{ tenant_id: A.id, host }]);
        }

        await expect(at(`${B.label}.${ZONE}`)).resolves.toEqual([]);
        await expect(at("elsewhere.example.test")).resolves.toEqual([]);
      }));

    async function change(who: Login, membership: string, to: string) {
      const current = { selector: secret(), verifier: randomBytes(32) };
      const fresh = { selector: secret(), verifier: randomBytes(32) };

      const { rows } = await db.query(
        "SELECT private.login_link_epoch($1)::int AS epoch",
        [who.id],
      );

      const answer = await ask("issue_address_change", [
        membership,
        "donor_account",
        who.id,
        who.email,
        to,
        current.selector,
        current.verifier,
        randomBytes(64),
        fresh.selector,
        fresh.verifier,
        randomBytes(64),
        SECONDS,
        true,
        z.tuple([z.object({ epoch: z.number() })]).parse(rows)[0].epoch,
      ]);

      return { current, fresh, answer: issuedAnswer.parse(answer) };
    }

    it("record_address_change and issue_address_change follow the same rule", () =>
      inTx(db, async () => {
        const { A, B, who, atA } = await setting();
        const other = await login();
        const otherAtA = await join(other, A.id);
        const to = `new-${randomUUID()}@example.test`;
        const landing = randomBytes(32);
        const asked = await change(who, atA, to);

        expect(asked.answer).toMatchObject({
          issued: true,
          host: `${A.label}.${ZONE}`,
          deliver_new: true,
        });

        await ask("press_protected_link", [
          asked.current.selector,
          "donor_account",
          asked.current.verifier,
          0,
          null,
          landing,
          randomBytes(64),
        ]);

        const at = async (host: string) => {
          await db.query("SAVEPOINT link");
          await db.query(
            "UPDATE public.protected_action_links SET host = $1 WHERE selector = ANY ($2)",
            [host, [asked.current.selector, asked.fresh.selector]],
          );

          const recorded = statusAnswer.parse(
            await ask("record_address_change", [
              asked.current.selector,
              "donor_account",
              landing,
              0,
              "address_change_current",
              who.id,
            ]),
          ).status;

          const next = await change(other, otherAtA, to);
          await db.query("ROLLBACK TO SAVEPOINT link");

          return { recorded, takesOver: next.answer.deliver_new };
        };

        const kept = { recorded: "waiting", takesOver: false };
        await expect(at(SHARED)).resolves.toEqual(kept);
        await expect(at(`${A.label}.${ZONE}`)).resolves.toEqual(kept);
        await expect(at(`${B.label}.${ZONE}`)).resolves.toEqual({
          recorded: "refused",
          takesOver: true,
        });
      }));

    async function registration(tenant: string, who: Login, host: string) {
      await db.query(
        "UPDATE auth.users SET email_confirmed_at = NULL WHERE id = $1",
        [who.id],
      );
      const held = await hold(tenant, who, host, "sealed", "registration");

      const { token } = z
        .object({ token: z.string() })
        .parse(await ask("reserve_login_finish", [who.id]));

      return {
        selector: held.selector,
        begin: () =>
          ask("begin_login_confirmation", [...KEY(held), who.id, token]),
        resume: async () =>
          statusAnswer.parse(await ask("open_login_confirmation", KEY(held)))
            .status,
      };
    }

    it.each(["shared", "current", "earlier", "foreign"] as const)(
      "checks the %s address when beginning registration confirmation",
      (address) =>
        inTx(db, async () => {
          const { A, B, who } = await setting();

          const hosts = {
            shared: SHARED,
            current: `${A.label}.${ZONE}`,
            earlier: `${A.earlier}.${ZONE}`,
            foreign: `${B.label}.${ZONE}`,
          };

          if (address === "shared") {
            await setZone(null);
          }

          const link = await registration(A.id, who, hosts[address]);
          await setZone(ZONE);
          await expect(link.begin()).resolves.toBe(address !== "foreign");
        }),
    );

    it("rechecks the address when resuming registration confirmation across the switch", () =>
      inTx(db, async () => {
        const { A, B, who } = await setting();
        await setZone(null);
        const link = await registration(A.id, who, SHARED);
        await expect(link.begin()).resolves.toBe(true);
        await db.query(
          `UPDATE auth.users SET email_confirmed_at = clock_timestamp(),
             last_sign_in_at = clock_timestamp() WHERE id = $1`,
          [who.id],
        );
        await setZone(ZONE);
        await expect(link.resume()).resolves.toBe("retry");

        for (const [label, expected] of [
          [A.label, "retry"],
          [A.earlier, "retry"],
          [B.label, "refused"],
        ] as const) {
          await db.query(
            "UPDATE public.protected_action_links SET host = $1 WHERE selector = $2",
            [`${label}.${ZONE}`, link.selector],
          );
          await expect(link.resume()).resolves.toBe(expected);
        }
      }));

    it("issue_account_claim_after_link follows the same rule", () =>
      inTx(db, async () => {
        const { A, B, who } = await setting();
        await db.query(
          "INSERT INTO public.legal_entities (tenant_id, name, country_code, currency, legal_name) VALUES ($1, 'E', 'US', 'usd', 'E')",
          [A.id],
        );
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', $1, true)",
          [A.id],
        );
        await db.query(
          `SELECT private.insert_giver_donor(
                    $1::uuid, public.donor_party_for_insert($1::uuid, null, 'Giver', $2), 'Giver', $2, null)`,
          [A.id, who.email],
        );

        const at = async (host: string) => {
          await db.query("SAVEPOINT link");

          const held = await hold(A.id, who, host, "opened", "registration");
          await db.query(
            "UPDATE public.protected_action_links SET names_giving_history = true WHERE selector = $1",
            [held.selector],
          );

          const started = await asCaller(
            db,
            { user: who.id, tenant: A.id, assignment: randomUUID() },
            "SELECT public.start_account_claim($1) AS r",
            [A.id],
            { "x-asym-tenant": A.id },
          );

          expect(started.ok, said(started)).toBe(true);

          const answer = await ask("issue_account_claim_after_link", [
            held.selector,
            held.landing,
            0,
            who.id,
            randomBytes(32),
          ]);

          await db.query("ROLLBACK TO SAVEPOINT link");

          return issuedAnswer.parse(answer).issued;
        };

        await expect(at(SHARED)).resolves.toBe(true);
        await expect(at(`${A.label}.${ZONE}`)).resolves.toBe(true);
        await expect(at(`${B.label}.${ZONE}`)).resolves.toBe(false);
      }));

    it("lets a zone stand only on the donor account's row, and only as a host name", () =>
      inTx(db, async () => {
        await setting();

        const written = async (surface: string, zone: string) => {
          const answer = await attempt(
            db,
            "UPDATE private.core_surface_hosts SET account_zone = $2 WHERE surface = $1",
            [surface, zone],
          );

          return answer.ok ? "written" : answer.code;
        };

        await expect(written("donor_account", ZONE)).resolves.toBe("written");
        await expect(
          written("donor_account", "account.localhost:3000"),
        ).resolves.toBe("written");
        await expect(written("staff", ZONE)).resolves.toBe("23514");

        for (const zone of ["", "Give.example", ".example", "a b", "x/y"]) {
          await expect(written("donor_account", zone), zone).resolves.toBe(
            "23514",
          );
        }
      }));

    it("keeps the zone when the running release writes the three hosts", () =>
      inTx(db, async () => {
        await setting();
        await db.query(
          `INSERT INTO private.core_surface_hosts AS h (surface, host)
           VALUES ('donor_account', 'moved.links.example.test'), ('staff', $1)
           ON CONFLICT (surface) DO UPDATE SET host = excluded.host
             WHERE h.host IS DISTINCT FROM excluded.host`,
          [STAFF],
        );

        const { rows } = await db.query(
          "SELECT host, account_zone FROM private.core_surface_hosts WHERE surface = 'donor_account'",
        );

        expect(rows).toEqual([
          { host: "moved.links.example.test", account_zone: ZONE },
        ]);
      }));

    const accountAt = async (tenant: string, email: string) =>
      z
        .string()
        .nullable()
        .parse(await ask("organization_account_membership", [tenant, email]));

    it.each(["active", "suspended"])(
      "finds a donor account alone at one organization that is %s, and no staff or missionary account",
      (status) =>
        inTx(db, async () => {
          const { A, B } = await setting();
          const staff = await login();
          const missionary = await login();
          const several = await login();
          await join(staff, A.id, "staff");
          await join(staff, B.id);
          await join(missionary, A.id, "missionary");
          await join(several, A.id, "staff");
          const asDonor = await join(several, A.id);
          await setStatus(A.id, status);

          await expect(accountAt(A.id, staff.email)).resolves.toBeNull();
          await expect(accountAt(A.id, missionary.email)).resolves.toBeNull();
          await expect(accountAt(A.id, several.email)).resolves.toBe(asDonor);
        }),
    );

    it("finds a person's account at one organization, active or suspended, whatever else they belong to", () =>
      inTx(db, async () => {
        const { A, B, who, atA, atB } = await setting();
        await expect(accountAt(A.id, who.email.toUpperCase())).resolves.toBe(
          atA,
        );
        await expect(accountAt(B.id, who.email)).resolves.toBe(atB);

        await setStatus(B.id, "suspended");
        await expect(accountAt(B.id, who.email)).resolves.toBe(atB);
        expect((await recovery(atB, who)).answer).toMatchObject({
          issued: true,
          host: `${B.label}.${ZONE}`,
        });

        await setStatus(B.id, "closed");
        await expect(accountAt(B.id, who.email)).resolves.toBeNull();

        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [atA],
        );
        await expect(accountAt(A.id, who.email)).resolves.toBeNull();
        await expect(
          accountAt(A.id, "nobody@links.example.test"),
        ).resolves.toBeNull();
      }));

    it("names the website of an active organization for its registration mail", () =>
      inTx(db, async () => {
        const { A } = await setting();
        const siteOf = () => ask("organization_account_site", [A.id]);
        await expect(siteOf()).resolves.toBeNull();

        const site = async (isDefault: boolean, status = "active") => {
          const { rows } = await db.query(
            "INSERT INTO public.sites (tenant_id, name, is_default, status) VALUES ($1, 'Site', $2, $3) RETURNING id",
            [A.id, isDefault, status],
          );

          return z.tuple([z.object({ id: z.string() })]).parse(rows)[0].id;
        };

        await site(false, "inactive");
        await expect(siteOf()).resolves.toBeNull();
        await site(false);
        const main = await site(true);
        await expect(siteOf()).resolves.toBe(main);
        await setStatus(A.id, "suspended");
        await expect(siteOf()).resolves.toBeNull();
      }));

    it("sends the registration mail that names the giving history to the organization's own address as well", () =>
      inTx(db, async () => {
        const { A } = await setting();

        const { rows } = await db.query(
          "INSERT INTO public.sites (tenant_id, name, is_default, status) VALUES ($1, 'Site', true, 'active') RETURNING id",
          [A.id],
        );

        const [site] = z.tuple([z.object({ id: z.string() })]).parse(rows);
        const newcomer = `new-${randomUUID()}@example.test`;

        const { rows: logins } = await db.query(
          "INSERT INTO auth.users (id, email) VALUES ($1, $2) RETURNING id",
          [randomUUID(), newcomer],
        );

        const [unconfirmed] = z
          .tuple([z.object({ id: z.string() })])
          .parse(logins);

        const issue = async () => {
          const selector = secret();

          const answer = issuedAnswer.parse(
            await ask("issue_registration_link", [
              site.id,
              unconfirmed.id,
              newcomer,
              selector,
              randomBytes(32),
              randomBytes(64),
              SECONDS,
            ]),
          );

          return {
            host: answer.host,
            named: await ask("link_names_giving_history", [selector]),
          };
        };

        await expect(issue()).resolves.toEqual({
          host: `${A.label}.${ZONE}`,
          named: true,
        });
        await setZone(null);
        await expect(issue()).resolves.toEqual({ host: SHARED, named: true });
      }));

    it("lets an earlier label lead to the organization's current one, never to another organization", () =>
      inTx(db, async () => {
        const { A } = await setting();

        const named = async (label: string) => {
          await role(db, "anon");

          const { rows } = await db.query(
            "SELECT tenant_id, current_label FROM public.resolve_donor_account_name($1)",
            [label],
          );

          await role(db, null);

          return z.array(z.unknown()).parse(rows);
        };

        const own = [{ tenant_id: A.id, current_label: A.label }];
        await expect(named(A.earlier)).resolves.toEqual(own);
        await expect(named(A.label)).resolves.toEqual(own);
      }));

    it("gives the new reads to the server only", () =>
      inTx(db, async () => {
        const { A, who } = await setting();

        for (const as of ["anon", "authenticated"]) {
          await expect(
            ask("organization_account_membership", [A.id, who.email], as),
          ).resolves.toMatch(/^42501/);
          await expect(
            ask("organization_account_site", [A.id], as),
          ).resolves.toMatch(/^42501/);
        }
      }));

    async function addressesOf(email: string) {
      await role(db, "service_role");

      const { rows } = await db.query(
        "SELECT tenant_id, membership_id, user_id, email, host FROM public.donor_account_addresses($1)",
        [email],
      );

      await role(db, null);

      return z.array(z.unknown()).parse(rows);
    }

    it("names each organization where an address has a live donor account, with that organization's own address", () =>
      inTx(db, async () => {
        const { A, B, who, atA, atB } = await setting();
        const staffed = await organization("staffed");
        const ended = await organization("ended");
        const closed = await organization("closed");
        const stranger = await organization("stranger");
        await join(who, staffed.id, "staff");
        const past = await join(who, ended.id);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [past],
        );
        await join(who, closed.id);
        await setStatus(closed.id, "closed");
        await join(await login(), stranger.id);
        await setStatus(B.id, "suspended");

        const at = (o: Organization, membership: string) => ({
          tenant_id: o.id,
          membership_id: membership,
          user_id: who.id,
          email: who.email,
          host: `${o.label}.${ZONE}`,
        });

        const found = await addressesOf(` ${who.email.toUpperCase()} `);
        expect(found).toHaveLength(2);
        expect(found).toEqual(expect.arrayContaining([at(A, atA), at(B, atB)]));
        await expect(
          addressesOf(who.email.replace("@", "\uFF20")),
        ).resolves.toEqual(found);
        await expect(addressesOf("nobody@links.example.test")).resolves.toEqual(
          [],
        );

        await setZone(null);
        await expect(addressesOf(who.email)).resolves.toEqual([]);

        for (const as of ["anon", "authenticated"]) {
          await expect(
            ask("donor_account_addresses", [who.email], as),
          ).resolves.toMatch(/^42501/);
        }
      }));

    const openAddressMail = (
      tenant: string,
      membership: string,
      recipient: string,
      changes: { recipient_kind?: string; metadata?: object } = {},
    ) =>
      ask("mail_delivery_open_anchored", [
        tenant,
        membership,
        {
          purpose: "auth_account_address",
          source_kind: "auth_request",
          source_id: membership,
          recipient_kind: "login",
          recipient_id: recipient,
          submission_key: `auth/${tenant}/${randomUUID()}/auth_account_address`,
          request_digest: "a".repeat(64),
          consent: { allowed: true },
          sender_ready: true,
          metadata: { source: "auth_mail", anchor_kind: "membership" },
          ...changes,
        },
      ]);

    const opened = z.object({ id: z.string() });

    it("records an address mail for the login of a live donor account, also while the organization is suspended, and repeats it on a later request", () =>
      inTx(db, async () => {
        const { A, B, who, atA, atB } = await setting();
        await setStatus(B.id, "suspended");

        for (const [tenant, membership] of [
          [A.id, atA],
          [A.id, atA],
          [B.id, atB],
        ] as const) {
          const { id } = opened.parse(
            await openAddressMail(tenant, membership, who.id),
          );

          const claimed = z
            .object({ claimed: z.literal(true), claimed_at: z.string() })
            .parse(
              await ask("mail_delivery_claim_anchored", [
                tenant,
                id,
                membership,
                "a".repeat(64),
                null,
                null,
                null,
                false,
              ]),
            );

          await ask("mail_delivery_settle_anchored", [
            tenant,
            id,
            membership,
            "sent",
            randomUUID(),
            null,
            null,
            claimed.claimed_at,
          ]);

          const { rows } = await db.query(
            `SELECT l.tenant_id, l.purpose, l.status, e.kind, e.reason, e.recipient_user_id
               FROM public.email_send_logs AS l
               JOIN public.communication_events AS e ON e.email_send_log_id = l.id
              WHERE l.id = $1`,
            [id],
          );

          expect(rows).toEqual([
            {
              tenant_id: tenant,
              purpose: "auth_account_address",
              status: "sent",
              kind: "account_access",
              reason: "auth_account_address",
              recipient_user_id: who.id,
            },
          ]);
        }
      }));

    it("refuses an address mail for anything but that login's own live donor account", () =>
      inTx(db, async () => {
        const { A, B, who, atA, atB } = await setting();
        const other = await login();
        const staff = await join(other, A.id, "staff");

        for (const [label, tenant, membership, recipient, changes] of [
          ["another organization", B.id, atA, who.id, {}],
          ["another login", A.id, atA, other.id, {}],
          ["a staff member", A.id, staff, other.id, {}],
          ["typed", A.id, atA, who.id, { recipient_kind: "typed" }],
          ["no anchor kind", A.id, atA, who.id, { metadata: {} }],
        ] as const) {
          await expect(
            openAddressMail(tenant, membership, recipient, changes),
            label,
          ).resolves.toMatch(/^42501/);
        }

        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [atB],
        );
        await expect(openAddressMail(B.id, atB, who.id)).resolves.toMatch(
          /^42501/,
        );
      }));
  },
);

test.skipIf(!ADMIN_URL)(
  "keeps other mail reasons through the address upgrade, rollback and reapplication",
  async () => {
    const migration = "20270357366722_al2671_donor_account_addresses.sql";

    const validate =
      "20270357366723_al2671_validate_donor_account_addresses_checks.sql";

    const replay = await openMailReplay(ADMIN_URL, migration);
    const history = new Client({ connectionString: replay.url });

    const reasonCheck = async () =>
      z.object({ allowed: z.string(), validated: z.boolean() }).parse(
        (
          await history.query(
            `SELECT pg_catalog.pg_get_constraintdef(oid) AS allowed,
                    convalidated AS validated
               FROM pg_catalog.pg_constraint
              WHERE conrelid = 'public.communication_events'::regclass
                AND conname = 'communication_events_reason_check'`,
          )
        ).rows[0],
      );

    try {
      await history.connect();
      await history.query(
        `ALTER TABLE public.communication_events
         DROP CONSTRAINT communication_events_reason_check,
         ADD CONSTRAINT communication_events_reason_check
           CHECK (reason IN ('auth_recovery', 'support_reply', 'another_mail')) NOT VALID`,
      );
      replay.apply(migration);
      await expect(reasonCheck()).resolves.toMatchObject({ validated: false });
      replay.apply(validate);
      const installed = await reasonCheck();
      expect(installed.validated).toBe(true);

      for (const reason of [
        "auth_recovery",
        "support_reply",
        "another_mail",
        "auth_account_address",
      ]) {
        expect(installed.allowed).toContain(`'${reason}'`);
      }

      replay.apply(`rollback_${migration}`);
      await expect(reasonCheck()).resolves.toEqual(installed);
      replay.apply(migration);
      replay.apply(validate);
      await expect(reasonCheck()).resolves.toEqual(installed);
    } finally {
      try {
        await history.end();
      } finally {
        await replay.close();
      }
    }
  },
  240_000,
);
