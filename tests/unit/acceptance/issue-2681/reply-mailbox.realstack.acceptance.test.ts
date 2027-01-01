import { randomUUID } from "node:crypto";

import { describe, expect, it, test } from "vitest";

import {
  confirmMailboxCheck,
  readReplyMailboxes,
  startMailboxCheck,
} from "../../../../packages/api/src/email/reply-mailbox";
import {
  codeIn,
  DEFAULT_REPLY,
  newMailbox,
  OUTSIDE,
  unreachable,
  useReplyDestinationHomes,
} from "./reply-destination-harness";
import type { Person } from "./reply-destination-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const FRESH_PROOF = { status: 403, code: "FRESH_PROOF_REQUIRED" };

const wrongFor = (code: string) =>
  code.replace(/.$/, (last) => (last === "7" ? "8" : "7"));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 a person proves a mailbox outside Asym",
  { timeout: 120_000 },
  () => {
    const homes = useReplyDestinationHomes("Mailbox");

    const {
      audited,
      calls,
      codeFor,
      confirm,
      countOf,
      db,
      later,
      proofs,
      rowOf,
      rowsOf,
      start,
      warned,
    } = homes;

    it("confirms a mailbox with the code that was sent there, and changes nothing else", async () => {
      const { ada, domain, tenant } = homes.home();
      const requestId = randomUUID();

      await expect(
        startMailboxCheck(ada.ports, {
          requestId,
          mailbox: " Jane.Doe+asym@Outside.Example.test ",
          label: "My work mailbox",
        }),
      ).resolves.toStrictEqual({ outcome: "started", checkId: requestId });
      expect(calls).toHaveLength(1);

      const code = codeIn(calls[0]);

      expect(calls[0]).toMatchObject({
        from: `Hope Mission <office@${domain}>`,
        to: "Jane.Doe+asym@outside.example.test",
        subject: "Confirm that you can read this mailbox",
        headers: { "Auto-Submitted": "auto-generated" },
      });
      expect(calls[0]).not.toHaveProperty("reply_to");
      expect(calls[0]?.html).toContain(code);
      expect(JSON.stringify(calls[0])).not.toContain(ada.login);

      await expect(confirm(ada, requestId, code)).resolves.toStrictEqual({
        outcome: "confirmed",
      });
      await expect(readReplyMailboxes(ada.ports)).resolves.toMatchObject({
        mailboxes: [
          { label: "My work mailbox", mailbox: "J•••@outside.example.test" },
        ],
        check: null,
      });
      await expect(
        rowOf(
          "SELECT reply_to_email FROM public.tenant_email_settings WHERE tenant_id = $1",
          [tenant],
        ),
      ).resolves.toStrictEqual({ reply_to_email: DEFAULT_REPLY });
      await expect(audited(tenant)).resolves.toStrictEqual([
        "reply_mailbox.check_started",
        "reply_mailbox.confirmed",
      ]);
    });

    describe("the person", () => {
      it("is the only one who can finish the check", async () => {
        const { ada, tenant } = homes.home();
        const bob = await homes.person(tenant);
        const mailbox = newMailbox();
        const { checkId, code } = await codeFor(ada, mailbox);

        await expect(confirm(bob, checkId, code)).resolves.toStrictEqual({
          outcome: "other_person",
        });
        await expect(proofs(tenant)).resolves.toStrictEqual([]);
        await expect(readReplyMailboxes(bob.ports)).resolves.toMatchObject({
          mailboxes: [],
          check: null,
        });
        await expect(confirm(ada, checkId, code)).resolves.toStrictEqual({
          outcome: "confirmed",
        });
        await expect(proofs(tenant)).resolves.toStrictEqual([
          {
            address: mailbox,
            method: "external_mailbox",
            revision: 1,
            proved_by: ada.login,
          },
        ]);
      });

      it("confirms the password again before each step", async () => {
        const { ada, tenant } = homes.home();
        const mailbox = newMailbox();
        const old = await homes.person(tenant, { proved: false });

        await expect(start(old, mailbox)).rejects.toMatchObject(FRESH_PROOF);
        expect(calls).toStrictEqual([]);

        const { checkId, code } = await codeFor(ada, mailbox);

        const proofOf = "private.staff_session_proofs WHERE session_id = $1";
        await expect(countOf(proofOf, [ada.session])).resolves.toBe(1);
        await db.query(`DELETE FROM ${proofOf}`, [ada.session]);
        await expect(confirm(ada, checkId, code)).rejects.toMatchObject(
          FRESH_PROOF,
        );
        await expect(proofs(tenant)).resolves.toStrictEqual([]);
      });

      it.each([
        ["a staff member who is no administrator", { admin: false }],
        ["a missionary", { admin: false, role: "missionary" }],
        ["a donor", { admin: false, role: "donor" }],
      ])("cannot be %s", async (_name, kind) => {
        const { tenant } = homes.home();
        const other = await homes.person(tenant, kind);

        await expect(start(other, newMailbox())).rejects.toMatchObject({
          code: "42501",
        });
        await expect(readReplyMailboxes(other.ports)).rejects.toMatchObject({
          code: "42501",
        });
        expect(calls).toStrictEqual([]);
        await expect(
          countOf("private.reply_destinations WHERE tenant_id = $1", [tenant]),
        ).resolves.toBe(0);
      });

      it("cannot finish after the right to manage replies is gone", async () => {
        const { ada, tenant } = homes.home();
        const { checkId, code } = await codeFor(ada, newMailbox());

        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
          [ada.assignment],
        );

        await expect(confirm(ada, checkId, code)).rejects.toMatchObject({
          code: "42501",
        });
        await expect(proofs(tenant)).resolves.toStrictEqual([]);
      });
    });

    describe("the code", () => {
      it("stops after five wrong tries, also for the right code", async () => {
        const { ada, tenant } = homes.home();
        const mailbox = newMailbox();
        const { checkId, code } = await codeFor(ada, mailbox);
        const answers: string[] = [];

        for (let tried = 1; tried <= 5; tried += 1) {
          const { outcome } = await confirm(ada, checkId, wrongFor(code));
          answers.push(outcome);
        }

        expect(answers).toStrictEqual([
          "wrong",
          "wrong",
          "wrong",
          "wrong",
          "ended",
        ]);
        await expect(confirm(ada, checkId, code)).resolves.toStrictEqual({
          outcome: "ended",
        });
        await expect(readReplyMailboxes(ada.ports)).resolves.toMatchObject({
          mailboxes: [],
          check: { mailbox, state: "tries_used" },
        });
        await expect(proofs(tenant)).resolves.toStrictEqual([]);
        await expect(audited(tenant)).resolves.toContain(
          "reply_mailbox.tries_used",
        );
      });

      it("stops after fifteen minutes", async () => {
        const { ada, tenant } = homes.home();
        const mailbox = newMailbox();
        const { checkId, code } = await codeFor(ada, mailbox);
        await later(tenant, 15);

        await expect(confirm(ada, checkId, code)).resolves.toStrictEqual({
          outcome: "ended",
        });
        await expect(readReplyMailboxes(ada.ports)).resolves.toMatchObject({
          check: { mailbox, state: "expired" },
        });
        await expect(proofs(tenant)).resolves.toStrictEqual([]);
      });

      it("works once, and a repeat of the same answer makes no second proof", async () => {
        const { ada, tenant } = homes.home();
        const { checkId, code } = await codeFor(ada, newMailbox());

        await expect(
          Promise.all([
            confirm(ada, checkId, code),
            confirm(ada, checkId, code),
          ]),
        ).resolves.toStrictEqual([
          { outcome: "confirmed" },
          { outcome: "confirmed" },
        ]);
        await expect(confirm(ada, checkId, code)).resolves.toStrictEqual({
          outcome: "confirmed",
        });
        await expect(proofs(tenant)).resolves.toHaveLength(1);
      });

      it.each([
        "UPDATE private.reply_destination_revisions SET proved_at = now() WHERE tenant_id = $1",
        "DELETE FROM private.reply_destination_revisions WHERE tenant_id = $1",
      ])(
        "leaves a proof that nobody can change afterwards: %s",
        async (sql) => {
          const { ada, tenant } = homes.home();
          const { checkId, code } = await codeFor(ada, newMailbox());
          await confirm(ada, checkId, code);
          const before = await proofs(tenant);

          await expect(db.query(sql, [tenant])).rejects.toMatchObject({
            code: "23514",
            message: "posted_fact_immutable",
          });
          await expect(proofs(tenant)).resolves.toStrictEqual(before);
        },
      );

      it("belongs to one check, and a text that is no code costs no try", async () => {
        const { ada, tenant } = homes.home();
        const first = await codeFor(ada, newMailbox());
        const second = await codeFor(ada, newMailbox());

        await expect(
          confirm(ada, second.checkId, first.code),
        ).resolves.toStrictEqual({ outcome: "wrong" });
        await expect(
          confirm(ada, second.checkId, "123456"),
        ).resolves.toStrictEqual({ outcome: "wrong" });
        await expect(
          rowsOf(
            "SELECT id, tries FROM private.reply_mailbox_checks WHERE tenant_id = $1 AND tries > 0",
            [tenant],
          ),
        ).resolves.toStrictEqual([{ id: second.checkId, tries: 1 }]);
      });

      it("has to be typed: a right answer that nobody finished proves nothing", async () => {
        const { ada, tenant } = homes.home();
        const { checkId, code } = await codeFor(ada, newMailbox());

        await expect(
          confirmMailboxCheck({ ...ada.ports, session: unreachable }, checkId, {
            code,
          }),
        ).rejects.toMatchObject({ safeOutcome: { code: "unconfirmed" } });
        await expect(proofs(tenant)).resolves.toStrictEqual([]);

        await later(tenant, 3);
        await expect(
          ada.call("confirm_reply_mailbox_check", {
            p_tenant_id: tenant,
            p_check_id: checkId,
          }),
        ).resolves.toMatchObject({ data: { outcome: "ended" } });
        await expect(confirm(ada, checkId, code)).resolves.toStrictEqual({
          outcome: "confirmed",
        });
      });
    });

    describe("a second check of the same mailbox", () => {
      it("waits a minute, then ends the first code", async () => {
        const { ada, tenant } = homes.home();
        const mailbox = newMailbox();
        const first = await codeFor(ada, mailbox);

        const { check } = await readReplyMailboxes(ada.ports);
        await expect(
          start(ada, mailbox.toUpperCase().replace("@", "+x@")),
        ).resolves.toStrictEqual({ outcome: "wait", until: check?.againAt });
        expect(calls).toHaveLength(1);

        await later(tenant, 1);
        const second = await codeFor(ada, mailbox);

        await expect(
          confirm(ada, first.checkId, first.code),
        ).resolves.toStrictEqual({ outcome: "ended" });
        await expect(
          confirm(ada, second.checkId, second.code),
        ).resolves.toStrictEqual({ outcome: "confirmed" });
      });

      it("keeps the earlier proof until the new one is confirmed", async () => {
        const { ada, tenant } = homes.home();
        const bob = await homes.person(tenant);
        const mailbox = newMailbox();
        const first = await codeFor(ada, mailbox);
        await confirm(ada, first.checkId, first.code);
        await later(tenant, 1);

        const second = await codeFor(bob, mailbox);
        await confirm(bob, second.checkId, wrongFor(second.code));
        await expect(readReplyMailboxes(ada.ports)).resolves.toMatchObject({
          mailboxes: [{ mailbox: `J•••@${OUTSIDE}` }],
        });

        await confirm(bob, second.checkId, second.code);
        await expect(readReplyMailboxes(ada.ports)).resolves.toMatchObject({
          mailboxes: [],
        });
        await expect(readReplyMailboxes(bob.ports)).resolves.toMatchObject({
          mailboxes: [{ mailbox: `J•••@${OUTSIDE}` }],
        });
        await expect(proofs(tenant)).resolves.toMatchObject([
          { revision: 1, proved_by: ada.login },
          { revision: 2, proved_by: bob.login },
        ]);
      });

      it("does not take one request id for two mailboxes", async () => {
        const { ada } = homes.home();
        const { checkId } = await codeFor(ada, newMailbox());

        await expect(
          start(ada, newMailbox(), { requestId: checkId }),
        ).rejects.toMatchObject({ status: 409, code: "key_reused" });
        expect(calls).toHaveLength(1);
      });

      it("takes one of two requests that come together", async () => {
        const { ada, tenant } = homes.home();
        const bob = await homes.person(tenant);
        const mailbox = newMailbox();

        const answers = await Promise.all([
          start(ada, mailbox),
          start(bob, mailbox),
        ]);

        expect(answers.map(({ outcome }) => outcome).toSorted()).toStrictEqual([
          "started",
          "wait",
        ]);
        expect(calls).toHaveLength(1);
        await expect(
          countOf(
            "private.reply_mailbox_checks WHERE tenant_id = $1 AND ended_at IS NULL",
            [tenant],
          ),
        ).resolves.toBe(1);
      });
    });

    describe("the address", () => {
      it.each([
        ["no domain", "jane"],
        ["a name", "Jane <jane@outside.example.test>"],
        ["two addresses", "jane@outside.example.test,ann@outside.example.test"],
        ["a second line", "jane@outside.example.test\nBcc: ann@x.test"],
        ["no dot", "jane@localhost"],
      ])("is refused with %s", async (_name, typed) => {
        await expect(start(homes.home().ada, typed)).resolves.toMatchObject({
          outcome: "refused",
          reason: "invalid",
        });
        expect(calls).toStrictEqual([]);
        await expect(audited(homes.home().tenant)).resolves.toStrictEqual([]);
      });

      it("may be on the domain that the organization writes from", async () => {
        const { ada, domain } = homes.home();

        await expect(start(ada, `jane@${domain}`)).resolves.toMatchObject({
          outcome: "started",
        });
        expect(calls).toHaveLength(1);
      });

      it("is refused when its mail arrives in Asym", async () => {
        const { ada, tenant } = homes.home();
        await homes.receiveAt(tenant, "giving@named.example.test");

        await expect(
          start(ada, "Giving@named.example.test"),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "received_here",
        });
        expect(calls).toStrictEqual([]);
        await expect(
          countOf("private.reply_destinations WHERE tenant_id = $1", [tenant]),
        ).resolves.toBe(0);
      });

      it.each([
        ["true", "anyone@elsewhere.example.test", "refused"],
        ["NULL", "anyone@elsewhere.example.test", "refused"],
        ["false", null, "started"],
      ])(
        "is judged by the owner of our addresses alone, which answers %s",
        async (answer, typed, outcome) => {
          const { ada, domain } = homes.home();

          await homes.withFunction(
            "private.support_owns_address(uuid, text)",
            `private.support_owns_address(p_tenant_id uuid, p_address text) RETURNS boolean
               LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT ${answer}::boolean $$`,
            async () => {
              await expect(
                start(ada, typed ?? `current@${domain}`),
              ).resolves.toMatchObject({ outcome });
            },
          );
          expect(calls).toHaveLength(outcome === "started" ? 1 : 0);
        },
      );

      describe("that an inbox has, while the owner of our addresses says it is not ours", () => {
        const ROUTES = "private.support_route_matches(uuid, text[])";

        const named = async () => {
          const { ada, tenant } = homes.home();
          const mailbox = newMailbox();
          await homes.receiveAt(tenant, mailbox);

          return await start(ada, mailbox);
        };

        const notOurs = (work: () => Promise<void>) =>
          homes.withFunction(
            "private.support_owns_address(uuid, text)",
            `private.support_owns_address(p_tenant_id uuid, p_address text) RETURNS boolean
               LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT false $$`,
            work,
          );

        it("is refused as long as that owner cannot see the inboxes", async () => {
          await notOurs(async () => {
            await homes.without(ROUTES, async () => {
              await expect(named()).resolves.toMatchObject({
                outcome: "refused",
                reason: "received_here",
              });
            });
          });
          expect(calls).toStrictEqual([]);
        });

        it("gets its code once that owner can see them", async () => {
          await notOurs(async () => {
            await homes.withFunction(
              ROUTES,
              `private.support_route_matches(p_tenant_id uuid, p_recipients text[])
                 RETURNS TABLE (source text, inbox_id text, route_id uuid)
                 LANGUAGE sql STABLE SET search_path = ''
                 AS $$ SELECT NULL::text, NULL::text, NULL::uuid WHERE false $$`,
              async () => {
                await expect(named()).resolves.toMatchObject({
                  outcome: "started",
                });
              },
            );
          });
          expect(calls).toHaveLength(1);
        });
      });

      it("counts exactly as written before the at sign", async () => {
        const { ada, tenant } = homes.home();
        const mailbox = newMailbox();
        const { checkId, code } = await codeFor(ada, mailbox);
        await confirm(ada, checkId, code);
        await later(tenant, 1);

        const other = await codeFor(ada, mailbox.replace("Jane", "jane"));
        await expect(proofs(tenant)).resolves.toHaveLength(1);
        await confirm(ada, other.checkId, other.code);
        await expect(proofs(tenant)).resolves.toMatchObject([
          { address: mailbox, revision: 1 },
          { address: mailbox.replace("Jane", "jane"), revision: 1 },
        ]);
      });
    });

    describe("another organization", () => {
      it("proves the same mailbox for itself, and neither learns of the other", async () => {
        const { ada, tenant } = homes.home();
        const away = await homes.newHome("Away");
        const mailbox = newMailbox();
        const here = await codeFor(ada, mailbox);
        const there = await codeFor(away.ada, mailbox);

        await expect(
          confirm(away.ada, here.checkId, here.code),
        ).resolves.toStrictEqual({ outcome: "ended" });
        await confirm(ada, here.checkId, here.code);
        await expect(readReplyMailboxes(away.ada.ports)).resolves.toMatchObject(
          { mailboxes: [], check: { id: there.checkId, state: "open" } },
        );
        await expect(proofs(tenant)).resolves.toHaveLength(1);
        await expect(proofs(away.tenant)).resolves.toStrictEqual([]);
      });

      it("may use the same request id, and learns nothing from it", async () => {
        const { ada } = homes.home();
        const away = await homes.newHome("Away");
        const { checkId, code } = await codeFor(ada, newMailbox());

        await expect(
          start(away.ada, newMailbox(), { requestId: checkId }),
        ).resolves.toStrictEqual({ outcome: "started", checkId });
        const theirs = codeIn(calls.at(-1));
        await expect(confirm(away.ada, checkId, code)).resolves.toStrictEqual({
          outcome: "wrong",
        });
        await expect(confirm(away.ada, checkId, theirs)).resolves.toStrictEqual(
          { outcome: "confirmed" },
        );
        await expect(confirm(ada, checkId, code)).resolves.toStrictEqual({
          outcome: "confirmed",
        });
      });
    });

    describe("the limits", () => {
      const earlier = async (
        tenant: string,
        login: string,
        mailboxes: string[],
        minutes: number,
        reason = "replaced",
      ) => {
        await db.query(
          `WITH made AS (
             INSERT INTO private.reply_destinations (tenant_id, method, address, created_by)
             SELECT $1, 'external_mailbox', a, $2 FROM unnest($3::text[]) AS a
             ON CONFLICT (tenant_id, method, address) DO UPDATE SET label = NULL
             RETURNING id, address)
           INSERT INTO private.reply_mailbox_checks (
             id, tenant_id, destination_id, address_key, started_by, assignment_id, started_at, ended_at, ended_reason)
           SELECT gen_random_uuid(), $1, m.id, private.reply_address_key(m.address), $2, gen_random_uuid(),
                  now() - make_interval(mins => $4), now(), $5
             FROM made AS m`,
          [tenant, login, mailboxes, minutes, reason],
        );
      };

      const many = (count: number) => Array.from({ length: count }, newMailbox);

      const HELD = {
        answer: { outcome: "wait", until: null },
        sent: 0,
        notes: [{ details: {} }],
        heard: ["held_back"],
      };

      const askedBy = async (person: Person, mailbox: string) => ({
        answer: await start(person, mailbox),
        sent: calls.length,
        notes: await rowsOf(
          `SELECT details - 'assignment_id' AS details FROM public.audit_logs
            WHERE tenant_id = $1 AND action = 'reply_mailbox.held_back'`,
          [person.ports.tenantId],
        ),
        heard: warned,
      });

      it("hold one person back after five in a quarter of an hour", async () => {
        const { ada, tenant } = homes.home();
        const bob = await homes.person(tenant);
        await earlier(tenant, ada.login, many(5), 14);

        await expect(askedBy(ada, newMailbox())).resolves.toStrictEqual(HELD);
        await expect(start(bob, newMailbox())).resolves.toMatchObject({
          outcome: "started",
        });
      });

      it("hold one organization back after twenty in an hour", async () => {
        const { ada, tenant } = homes.home();
        await earlier(tenant, randomUUID(), many(20), 59);

        await expect(askedBy(ada, newMailbox())).resolves.toStrictEqual(HELD);
      });

      it.each([
        ["three in a quarter of an hour", 3, 14],
        ["six in a day", 6, 23 * 60],
      ])(
        "hold one address back after %s, wherever they were asked for",
        async (_name, count, minutes) => {
          const mailbox = newMailbox();

          for (let asked = 0; asked < count; asked += 1) {
            const { tenant } = await homes.newTenant("Elsewhere");
            await earlier(tenant, randomUUID(), [mailbox], minutes);
          }

          await expect(
            askedBy(homes.home().ada, mailbox.toLowerCase()),
          ).resolves.toStrictEqual(HELD);
        },
      );

      it("let an operator hear of one person who asks for many addresses", async () => {
        const { ada, tenant } = homes.home();
        await earlier(tenant, ada.login, many(3), 20 * 60);

        await codeFor(ada, newMailbox());
        expect(warned).toStrictEqual([]);
        await codeFor(ada, newMailbox());
        expect(warned).toStrictEqual(["many_addresses"]);
      });

      it("let an operator hear of one address that several organizations ask for", async () => {
        const { ada } = homes.home();
        const mailbox = newMailbox();

        const [first, second] = [
          await homes.newTenant("First"),
          await homes.newTenant("Second"),
        ];

        await earlier(first.tenant, randomUUID(), [mailbox], 20 * 60);
        await codeFor(ada, mailbox);
        expect(warned).toStrictEqual([]);

        await earlier(second.tenant, randomUUID(), [mailbox], 60);
        await later(homes.home().tenant, 2);
        await codeFor(ada, mailbox);
        expect(warned).toStrictEqual(["many_organizations"]);
      });

      it("let an operator hear of codes that are guessed again and again", async () => {
        const { ada, tenant } = homes.home();
        await earlier(tenant, ada.login, many(1), 60, "tries_used");
        const { checkId, code } = await codeFor(ada, newMailbox());

        for (let tried = 1; tried <= 4; tried += 1) {
          await confirm(ada, checkId, wrongFor(code));
        }

        expect(warned).toStrictEqual([]);
        await expect(
          confirm(ada, checkId, wrongFor(code)),
        ).resolves.toStrictEqual({ outcome: "ended" });
        expect(warned).toStrictEqual(["repeated_failure"]);
      });

      it("hold everybody back after a hundred in a quarter of an hour", async () => {
        const { tenant } = await homes.newTenant("Busy");
        await earlier(tenant, randomUUID(), many(100), 14);

        try {
          await expect(
            askedBy(homes.home().ada, newMailbox()),
          ).resolves.toStrictEqual(HELD);
        } finally {
          await later(tenant, 60);
        }
      });
    });

    describe("a signed-in administrator who calls the commands directly", () => {
      it("proves nothing without the server", async () => {
        const { ada, tenant } = homes.home();
        const requestId = randomUUID();

        await expect(
          ada.call("request_reply_mailbox_check", {
            p_tenant_id: tenant,
            p_request_id: requestId,
            p_address: newMailbox(),
            p_label: null,
          }),
        ).resolves.toMatchObject({ data: { outcome: "started" } });
        await expect(
          ada.call("confirm_reply_mailbox_check", {
            p_tenant_id: tenant,
            p_check_id: requestId,
          }),
        ).resolves.toMatchObject({ data: { outcome: "ended" } });
        await expect(proofs(tenant)).resolves.toStrictEqual([]);
      });

      it.each([
        [
          "issue_reply_mailbox_check",
          { p_key_id: "k", p_code_digest: "\\x00", p_frozen: {} },
        ],
        ["try_reply_mailbox_code", { p_user_id: randomUUID(), p_digests: {} }],
      ])("cannot call %s", async (name, args) => {
        const { ada, tenant } = homes.home();

        await expect(
          ada.call(name, {
            p_expected_tenant_id: tenant,
            p_check_id: randomUUID(),
            ...args,
          }),
        ).resolves.toMatchObject({ data: null, error: { code: "42501" } });
      });
    });
  },
);
