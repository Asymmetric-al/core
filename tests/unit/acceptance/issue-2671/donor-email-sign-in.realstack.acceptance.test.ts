import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";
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

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const SHARED = "donor.sign-in.example.test";
const ZONE = "give.sign-in.example.test";
const SECONDS = 1800;

const answerRow = z.object({ r: z.unknown() });
const idRow = z.tuple([z.object({ id: z.string() })]);
const statusAnswer = z.object({ status: z.string() });
const issuedAnswer = z.object({ issued: z.boolean() });

const secret = () => randomBytes(32).toString("base64url");
const digest = (text: string) => createHash("sha256").update(text).digest();

type Organization = { id: string; label: string; sender: string };

type Mail = { selector: string; verifier: Buffer; code: Buffer };

describe.skipIf(!ADMIN_URL)(
  "a donor signs in on their organization's address by one mail with a link and a code (AL-2671, FR-59, FR-87)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(() => endClean(db));

    const setZone = (zone: string | null) =>
      db.query(
        `INSERT INTO private.core_surface_hosts (surface, host, account_zone) VALUES ('donor_account', $1, $2)
         ON CONFLICT (surface) DO UPDATE SET host = excluded.host, account_zone = excluded.account_zone`,
        [SHARED, zone],
      );

    async function organization(word: string): Promise<Organization> {
      const id = randomUUID();
      const label = `${word}-${id.slice(0, 8)}`;

      await db.query(
        "INSERT INTO public.tenants (id, name, slug) VALUES ($1, $2, $3)",
        [id, word, label],
      );

      const { rows } = await db.query(
        `INSERT INTO public.tenant_email_settings (tenant_id) VALUES ($1)
         ON CONFLICT (tenant_id) DO UPDATE SET updated_at = now() RETURNING id`,
        [id],
      );

      return { id, label, sender: idRow.parse(rows)[0].id };
    }

    async function login(email: string, confirmed = true): Promise<string> {
      const id = randomUUID();

      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, CASE WHEN $3 THEN now() END)",
        [id, email, confirmed],
      );
      await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [id]);

      return id;
    }

    async function setting() {
      await setZone(ZONE);

      return {
        A: await organization("first"),
        B: await organization("second"),
        email: `sign-in-${randomUUID()}@example.test`,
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

    const newMail = (): Mail => ({
      selector: secret(),
      verifier: randomBytes(32),
      code: randomBytes(32),
    });

    const issue = (to: Organization, email: string, mail: Mail) =>
      ask("issue_sign_in", [
        to.id,
        to.sender,
        email,
        mail.selector,
        mail.verifier,
        mail.code,
        SECONDS,
      ]);

    async function mailed(to: Organization, email: string) {
      const mail = newMail();
      const answer = issuedAnswer.parse(await issue(to, email, mail));
      expect(answer.issued).toBe(true);

      return mail;
    }

    const byLink = async (
      at: Organization,
      mail: Mail,
      landing: Buffer | null,
      verifier = mail.verifier,
    ) =>
      statusAnswer.parse(
        await ask("redeem_sign_in", [
          at.id,
          mail.selector,
          verifier,
          null,
          landing,
        ]),
      ).status;

    const byCode = async (
      at: Organization,
      mail: Mail,
      landing: Buffer | null,
      code = mail.code,
    ) =>
      statusAnswer.parse(
        await ask("redeem_sign_in", [
          at.id,
          mail.selector,
          null,
          code,
          landing,
        ]),
      ).status;

    const bind = (
      at: Organization,
      mail: Mail,
      landing: Buffer,
      user: string,
    ) => ask("bind_sign_in", [at.id, mail.selector, landing, user]);

    const release = (at: Organization, mail: Mail, landing: Buffer | null) =>
      ask("release_sign_in", [at.id, mail.selector, landing]);

    async function rowOf(mail: Mail) {
      const { rows } = await db.query(
        `SELECT status, code_tries, redeemed_at IS NULL AS unpressed, landing_digest IS NULL AS unlanded,
                landing_expires_at IS NULL AS unlimited, recipient_user_id
           FROM public.protected_action_links WHERE selector = $1`,
        [mail.selector],
      );

      return z.tuple([z.unknown()]).parse(rows)[0];
    }

    const change = (mail: Mail, assignment: string) =>
      db.query(
        `UPDATE public.protected_action_links SET ${assignment} WHERE selector = $1`,
        [mail.selector],
      );

    it("leads to the organization's own address, and to nobody while no zone is written", () =>
      inTx(db, async () => {
        const { A, B, email } = await setting();
        await expect(issue(A, email, newMail())).resolves.toMatchObject({
          issued: true,
          host: `${A.label}.${ZONE}`,
        });
        await expect(
          issue({ ...A, sender: B.sender }, email, newMail()),
        ).resolves.toEqual({ issued: false });

        for (const [status, issued] of [
          ["suspended", true],
          ["closed", false],
        ] as const) {
          await db.query(
            "UPDATE public.tenants SET status = $2 WHERE id = $1",
            [A.id, status],
          );
          await expect(
            issue(A, email, newMail()),
            status,
          ).resolves.toMatchObject({ issued });
        }

        await setZone(null);
        await expect(issue(B, email, newMail())).resolves.toEqual({
          issued: false,
        });
      }));

    it("answers the same for a login and for an address nobody knows, and stores no login", () =>
      inTx(db, async () => {
        const { A, email } = await setting();
        const unknown = `nobody-${randomUUID()}@example.test`;
        await login(email);

        for (const address of [email, unknown]) {
          const mail = await mailed(A, address.toUpperCase());
          await expect(rowOf(mail)).resolves.toMatchObject({
            status: "issued",
            recipient_user_id: null,
          });
        }
      }));

    it("ends link and code together, whichever is used, and by a newer mail", () =>
      inTx(db, async () => {
        const { A, B, email } = await setting();

        for (const [use, other] of [
          [byLink, byCode],
          [byCode, byLink],
        ] as const) {
          const older = await mailed(A, email);
          const mail = await mailed(A, email);
          await expect(byLink(A, older, randomBytes(32))).resolves.toBe(
            "ended",
          );
          await expect(byCode(A, older, randomBytes(32))).resolves.toBe(
            "ended",
          );
          await expect(use(A, mail, null)).resolves.toBe("ready");
          await expect(use(A, mail, randomBytes(32))).resolves.toBe("redeemed");
          await expect(use(A, mail, randomBytes(32))).resolves.toBe("ended");
          await expect(other(A, mail, randomBytes(32))).resolves.toBe("ended");
        }

        const atB = await mailed(B, email);
        await mailed(A, email);
        await expect(byLink(B, atB, randomBytes(32))).resolves.toBe("redeemed");
      }));

    it("refuses what does not belong together and another organization's mail", () =>
      inTx(db, async () => {
        const { A, B, email } = await setting();
        const mail = await mailed(A, email);
        const landing = randomBytes(32);

        await expect(byLink(B, mail, landing)).resolves.toBe("refused");
        await expect(byCode(B, mail, landing)).resolves.toBe("refused");
        await expect(byLink(A, mail, landing, randomBytes(32))).resolves.toBe(
          "refused",
        );

        for (const [verifier, code] of [
          [null, null],
          [mail.verifier, mail.code],
        ]) {
          await expect(
            ask("redeem_sign_in", [
              A.id,
              mail.selector,
              verifier,
              code,
              landing,
            ]),
          ).resolves.toEqual({ status: "refused" });
        }

        await expect(byLink(A, mail, null)).resolves.toBe("ready");
        await change(
          mail,
          "created_at = now() - interval '31 minutes', expires_at = now() - interval '1 minute'",
        );
        await expect(byLink(A, mail, landing)).resolves.toBe("ended");
      }));

    it("takes five wrong codes, then no code at all, while the link still works", () =>
      inTx(db, async () => {
        const { A, email } = await setting();
        const mail = await mailed(A, email);

        for (let tried = 1; tried <= 5; tried += 1) {
          await expect(
            byCode(A, mail, randomBytes(32), randomBytes(32)),
          ).resolves.toBe("refused");
          await expect(rowOf(mail)).resolves.toMatchObject({
            code_tries: tried,
          });
        }

        await expect(byCode(A, mail, randomBytes(32))).resolves.toBe("refused");
        await expect(byLink(A, mail, randomBytes(32))).resolves.toBe(
          "redeemed",
        );
      }));

    it("gives a platform operator no session by mail", () =>
      inTx(db, async () => {
        const { A, email } = await setting();
        const user = await login(email);
        const mail = await mailed(A, email);
        const landing = randomBytes(32);
        await expect(byLink(A, mail, landing)).resolves.toBe("redeemed");
        await db.query(
          "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'acceptance', 'Sign-in fixture')",
          [user],
        );
        await expect(bind(A, mail, landing, user)).resolves.toBe(false);

        const next = await mailed(A, email);
        await expect(byLink(A, next, landing)).resolves.toBe("refused");
        await expect(byCode(A, next, landing)).resolves.toBe("refused");
      }));

    it("binds once, with the same landing, to the confirmed login of exactly that mailbox", () =>
      inTx(db, async () => {
        const { A, B, email } = await setting();
        const user = await login(email);
        const other = await login(`other-${email}`);
        const mail = await mailed(A, email);
        const landing = randomBytes(32);

        await expect(bind(A, mail, landing, user)).resolves.toBe(false);
        await expect(byCode(A, mail, landing)).resolves.toBe("redeemed");

        for (const [label, at, held, who] of [
          ["another landing", A, randomBytes(32), user],
          ["another login", A, landing, other],
          ["another organization", B, landing, user],
        ] as const) {
          await expect(bind(at, mail, held, who), label).resolves.toBe(false);
        }

        await db.query(
          "UPDATE auth.users SET email_confirmed_at = NULL WHERE id = $1",
          [user],
        );
        await expect(bind(A, mail, landing, user)).resolves.toBe(false);
        await db.query(
          "UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1",
          [user],
        );
        await expect(bind(A, mail, landing, user)).resolves.toBe(true);
        await expect(bind(A, mail, landing, user)).resolves.toBe(false);
        await expect(release(A, mail, landing)).resolves.toBe(false);
        await expect(rowOf(mail)).resolves.toMatchObject({
          status: "opened",
          recipient_user_id: user,
        });
      }));

    it("gives back a proof that led to no session: the same link and code work again", () =>
      inTx(db, async () => {
        const { A, B, email } = await setting();
        const mail = await mailed(A, email);
        const first = randomBytes(32);

        await expect(release(A, mail, first)).resolves.toBe(false);
        await byCode(A, mail, first, randomBytes(32));
        await expect(byLink(A, mail, first)).resolves.toBe("redeemed");
        await expect(release(A, mail, randomBytes(32))).resolves.toBe(false);
        await expect(release(A, mail, null)).resolves.toBe(false);
        await expect(release(B, mail, first)).resolves.toBe(false);
        await expect(release(A, mail, first)).resolves.toBe(true);
        await expect(rowOf(mail)).resolves.toEqual({
          status: "issued",
          code_tries: 1,
          unpressed: true,
          unlanded: true,
          unlimited: true,
          recipient_user_id: null,
        });
        await expect(release(A, mail, first)).resolves.toBe(false);

        const second = randomBytes(32);
        await expect(byCode(A, mail, second)).resolves.toBe("redeemed");
        await expect(release(A, mail, first)).resolves.toBe(false);
        await expect(release(A, mail, second)).resolves.toBe(true);
        await expect(byLink(A, mail, first)).resolves.toBe("redeemed");
      }));

    it("gives nothing back after five minutes, after the mail's end or after a newer mail", () =>
      inTx(db, async () => {
        const { A, email } = await setting();
        const first = randomBytes(32);
        const second = randomBytes(32);
        const third = randomBytes(32);

        const late = await mailed(A, email);
        await byLink(A, late, first);
        await change(late, "landing_expires_at = clock_timestamp()");
        await expect(release(A, late, first)).resolves.toBe(false);

        const ended = await mailed(A, email);
        await byLink(A, ended, second);
        await change(
          ended,
          "created_at = now() - interval '31 minutes', expires_at = now() - interval '1 minute'",
        );
        await expect(release(A, ended, second)).resolves.toBe(false);

        const older = await mailed(A, email);
        await byLink(A, older, third);
        const newer = await mailed(A, email);
        await expect(release(A, older, third)).resolves.toBe(false);
        await expect(rowOf(older)).resolves.toMatchObject({
          status: "replaced",
        });
        await expect(byLink(A, newer, null)).resolves.toBe("ready");
      }));

    async function givingRecord(at: Organization, email: string) {
      await db.query(
        "INSERT INTO public.legal_entities (tenant_id, name, country_code, currency, legal_name) VALUES ($1, 'E', 'US', 'usd', 'E')",
        [at.id],
      );
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', $1, true)",
        [at.id],
      );
      await db.query(
        `SELECT private.insert_giver_donor(
                  $1::uuid, public.donor_party_for_insert($1::uuid, null, 'Giver', $2), 'Giver', $2, null)`,
        [at.id, email],
      );
    }

    async function signedIn(at: Organization, user: string) {
      const caller = { user, tenant: at.id, assignment: randomUUID() };

      const call = async (sql: string, params: unknown[]) => {
        const answer = await asCaller(db, caller, sql, params, {
          "x-asym-tenant": at.id,
        });

        assert(answer.ok, said(answer));

        return answer.rows;
      };

      return {
        startClaim: () =>
          call("SELECT public.start_account_claim($1) AS r", [at.id]),
        redeemClaim: async (token: string) =>
          z
            .tuple([z.object({ r: statusAnswer })])
            .parse(
              await call("SELECT public.redeem_account_claim($1, $2) AS r", [
                at.id,
                token,
              ]),
            )[0].r.status,
        claims: async () =>
          z
            .array(statusAnswer)
            .parse(
              await call("SELECT status FROM public.account_claim_status($1)", [
                at.id,
              ]),
            )
            .map(({ status }) => status),
      };
    }

    it("claims the donor record of the proven mailbox, and only after the proof is bound", () =>
      inTx(db, async () => {
        const { A, email } = await setting();
        await givingRecord(A, email);
        const mail = await mailed(A, email);
        const landing = randomBytes(32);
        const token = secret();
        const user = await login(email);
        const person = await signedIn(A, user);
        await person.startClaim();

        const claim = async (held = landing) =>
          issuedAnswer.parse(
            await ask("issue_account_claim_after_link", [
              mail.selector,
              held,
              0,
              user,
              digest(token),
            ]),
          ).issued;

        await expect(claim()).resolves.toBe(false);
        await byCode(A, mail, landing);
        await expect(claim()).resolves.toBe(false);
        await expect(bind(A, mail, landing, user)).resolves.toBe(true);
        await expect(claim(randomBytes(32))).resolves.toBe(false);
        await expect(claim()).resolves.toBe(true);
        await expect(person.redeemClaim(token)).resolves.toBe("linked");

        await expect(
          ask("organization_account_membership", [A.id, email]),
        ).resolves.toEqual(expect.any(String));
      }));

    it("links the record once when a claim mail is opened again after signing in by mail, and tells that person it is linked", () =>
      inTx(db, async () => {
        const { A, email } = await setting();
        await givingRecord(A, email);
        const user = await login(email);
        await db.query(
          "INSERT INTO authz.memberships (user_id, tenant_id, role) VALUES ($1, $2, 'donor')",
          [user, A.id],
        );
        const person = await signedIn(A, user);

        const site = await db.query(
          "INSERT INTO public.sites (tenant_id, name, is_default, primary_domain) VALUES ($1, 'Site', true, $2) RETURNING id",
          [A.id, `${A.label}.give.example.test`],
        );

        const [earlier, later] = [secret(), secret()];
        const claimMail = newMail();
        await person.startClaim();

        await expect(
          ask("issue_account_claim_link", [
            idRow.parse(site.rows)[0].id,
            user,
            claimMail.selector,
            claimMail.verifier,
            randomBytes(64),
            digest(earlier),
          ]),
        ).resolves.toMatchObject({ issued: true });
        await expect(person.claims()).resolves.toEqual([]);

        const mail = await mailed(A, email);
        const landing = randomBytes(32);
        await byLink(A, mail, landing);
        await expect(bind(A, mail, landing, user)).resolves.toBe(true);
        await person.startClaim();

        await expect(
          ask("issue_account_claim_after_link", [
            mail.selector,
            landing,
            0,
            user,
            digest(later),
          ]),
        ).resolves.toMatchObject({ issued: true });
        await expect(person.redeemClaim(later)).resolves.toBe("linked");

        await expect(rowOf(claimMail)).resolves.toMatchObject({
          status: "issued",
        });
        await expect(person.redeemClaim(earlier)).resolves.toBe("refused");
        await expect(person.claims()).resolves.toEqual(["verified"]);

        const links = await db.query(
          "SELECT linked_via FROM public.account_links WHERE tenant_id = $1",
          [A.id],
        );

        expect(links.rows).toEqual([{ linked_via: "account_claim" }]);
      }));

    it("counts sign-in mails: three per mailbox with the other mails, thirty per visitor, and per organization", () =>
      inTx(db, async () => {
        const run = randomUUID();

        const allowed = async (
          name: string,
          keys: (nth: number) => [string, string],
          times: number,
        ) => {
          let passed = 0;

          for (let nth = 0; nth < times; nth += 1) {
            passed += (await ask(name, keys(nth))) === true ? 1 : 0;
          }

          return passed;
        };

        await expect(
          allowed(
            "take_sign_in_mail",
            (n) => [`${run}|a|m${n}`, `${run}|a|visitor|sign_in`],
            31,
          ),
        ).resolves.toBe(30);
        await expect(
          allowed(
            "take_link_issuance",
            (n) => [`${run}|a|n${n}`, `${run}|a|visitor`],
            11,
          ),
        ).resolves.toBe(10);

        const mailbox = `${run}|a|one`;
        await expect(
          allowed("take_sign_in_mail", (n) => [mailbox, `${run}|v${n}`], 2),
        ).resolves.toBe(2);
        await expect(
          allowed("take_link_issuance", (n) => [mailbox, `${run}|w${n}`], 2),
        ).resolves.toBe(1);
        await expect(
          ask("take_sign_in_mail", [`${run}|b|one`, `${run}|b|visitor`]),
        ).resolves.toBe(true);
      }));

    it("records the mail for the link itself, without a login and without a history event", () =>
      inTx(db, async () => {
        const { A, B, email } = await setting();
        const mail = await mailed(A, email);

        const link = await ask("mail_link_source_id", [
          "sign_in",
          mail.selector,
        ]);

        const open = (tenant: string, recipientKind = "typed") =>
          ask("mail_delivery_open_anchored", [
            tenant,
            link,
            {
              purpose: "auth_sign_in",
              submission_key: `auth/${randomUUID()}/auth_sign_in`,
              source_kind: "auth_request",
              source_id: link,
              recipient_kind: recipientKind,
              recipient_id: link,
              consent: { allowed: true },
              sender_ready: true,
              request_digest: "a".repeat(64),
              metadata: { source: "auth_mail" },
            },
          ]);

        const opened = z.object({ id: z.string() }).parse(await open(A.id));

        const { rows } = await db.query(
          `SELECT l.purpose, l.recipient_kind, l.recipient_id = l.source_id AS itself, count(e.id)::int AS events
             FROM public.email_send_logs AS l
             LEFT JOIN public.communication_events AS e ON e.email_send_log_id = l.id
            WHERE l.id = $1 GROUP BY l.id`,
          [opened.id],
        );

        expect(rows).toEqual([
          {
            purpose: "auth_sign_in",
            recipient_kind: "typed",
            itself: true,
            events: 0,
          },
        ]);
        await expect(open(A.id, "login"), "login").resolves.toMatch(
          /^(?:42501|23514)/,
        );
        await expect(open(B.id), "elsewhere").resolves.toMatch(/^42501/);
        await byLink(A, mail, randomBytes(32));
        await expect(open(A.id), "used").resolves.toMatch(/^42501/);
      }));

    it("ends a mail that was not sent, and leaves the older commands out of it", () =>
      inTx(db, async () => {
        const { A, email } = await setting();
        const mail = await mailed(A, email);
        await expect(
          ask("press_protected_link", [
            mail.selector,
            "donor_account",
            mail.verifier,
            0,
            null,
            randomBytes(32),
            null,
          ]),
        ).resolves.toMatchObject({ status: "refused" });
        await expect(
          ask("end_unsent_protected_link", [mail.selector, mail.verifier]),
        ).resolves.toMatchObject({ ended: true });
        await expect(byCode(A, mail, randomBytes(32))).resolves.toBe("ended");
      }));

    it("gives its commands to the server only", () =>
      inTx(db, async () => {
        const { A, email } = await setting();
        const mail = await mailed(A, email);

        const calls: [string, unknown[]][] = [
          [
            "issue_sign_in",
            [
              A.id,
              A.sender,
              email,
              secret(),
              mail.verifier,
              mail.code,
              SECONDS,
            ],
          ],
          [
            "redeem_sign_in",
            [A.id, mail.selector, mail.verifier, null, randomBytes(32)],
          ],
          [
            "bind_sign_in",
            [A.id, mail.selector, randomBytes(32), randomUUID()],
          ],
          ["release_sign_in", [A.id, mail.selector, randomBytes(32)]],
          ["take_sign_in_mail", ["mailbox", "visitor"]],
        ];

        for (const as of ["anon", "authenticated"]) {
          for (const [name, params] of calls) {
            await expect(
              ask(name, params, as),
              `${as} ${name}`,
            ).resolves.toMatch(/^42501/);
          }
        }
      }));

    it("lets one of two win who use link and code at the same moment", async () => {
      const second = new Client({ connectionString: ADMIN_URL });
      await second.connect();

      const { rows: before } = await db.query(
        "SELECT surface, host, account_zone FROM private.core_surface_hosts WHERE surface = 'donor_account'",
      );

      const { A, email } = await setting();

      try {
        await db.query("BEGIN");
        const mail = await mailed(A, email);
        await db.query("COMMIT");

        await db.query("BEGIN");
        await expect(byLink(A, mail, randomBytes(32))).resolves.toBe(
          "redeemed",
        );
        await second.query("BEGIN");
        await second.query("SET LOCAL ROLE service_role");

        const meanwhile = second.query(
          "SELECT public.redeem_sign_in($1, $2, NULL, $3, $4) ->> 'status' AS r",
          [A.id, mail.selector, mail.code, randomBytes(32)],
        );

        await db.query("SELECT pg_catalog.pg_sleep(0.2)");
        await db.query("COMMIT");
        expect((await meanwhile).rows).toEqual([{ r: "ended" }]);
        await second.query("COMMIT");
      } finally {
        await second.end();
        await db.query("ROLLBACK");
        await role(db, null);
        await db.query(
          "DELETE FROM public.protected_action_links WHERE tenant_id = $1",
          [A.id],
        );

        const [host] = z
          .array(
            z.object({ host: z.string(), account_zone: z.string().nullable() }),
          )
          .parse(before);

        await (host
          ? db.query(
              "UPDATE private.core_surface_hosts SET host = $1, account_zone = $2 WHERE surface = 'donor_account'",
              [host.host, host.account_zone],
            )
          : db.query(
              "DELETE FROM private.core_surface_hosts WHERE surface = 'donor_account'",
            ));
      }
    });
  },
);
