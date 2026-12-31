import { createHash } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { missionaryStatementOf } from "../../../../packages/api/src/admin/payment-accounts/answer";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import { createProviderSession } from "../shared/provider-session";
import {
  NAMED,
  NAMING_STATEMENT,
  NEW_STATEMENT,
  PERSON,
  REASON,
  SAVE_SQL,
  STATEMENT,
  missionaryWordsKit,
} from "./al695-missionary-words-harness";
import { readText } from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  endClean,
  inTx,
  outcomeOf,
  pidOf,
  role,
  staff,
  twoSessions,
} from "./wp8a-rest2a-harness";
import type { Staff } from "./wp8a-rest2a-harness";

const NONE = { text: null, version: 0 };

const INVALID = {
  ok: false,
  code: "22023",
  message: "missionary_statement_invalid",
};

const NAMES_A_PERSON = {
  ok: false,
  code: "23514",
  message: "missionary_statement_names_person",
};

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "staff write what donors read when they give to a missionary (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = missionaryWordsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    type World = Awaited<ReturnType<typeof kit.world>>;

    const ask = async (w: World, text: unknown, version: unknown) =>
      await asCaller(db, w.admin, SAVE_SQL, [
        w.A.tenant,
        w.A.entity,
        text,
        version,
        REASON,
      ]);

    const versions = async (tenant: string) =>
      await kit.rows(
        `select legal_entity_id, version::int, statement, saved_by
           from private.missionary_gift_statements where tenant_id=$1 order by legal_entity_id, version`,
        [tenant],
      );

    it("saves, changes and clears one statement for each legal entity, and keeps every version", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await expect(
          kit.savedStatement(w.admin, w.A.entity),
        ).resolves.toStrictEqual(NONE);

        await expect(
          kit.saveStatement(w.admin, w.A.entity, STATEMENT),
        ).resolves.toStrictEqual({
          tenant_id: w.A.tenant,
          legal_entity_id: w.A.entity,
          missionary_statement: STATEMENT,
          missionary_statement_version: 1,
          changed: true,
        });
        await expect(
          kit.saveStatement(w.other, w.A.entity, NEW_STATEMENT),
        ).resolves.toMatchObject({ missionary_statement_version: 2 });
        await expect(
          kit.saveStatement(w.other, w.A.entity, ""),
        ).resolves.toMatchObject({
          missionary_statement: null,
          missionary_statement_version: 3,
          changed: true,
        });
        await expect(
          kit.savedStatement(w.admin, w.A.entity),
        ).resolves.toStrictEqual({ text: null, version: 3 });

        await expect(versions(w.A.tenant)).resolves.toStrictEqual(
          [
            { version: 1, statement: STATEMENT, saved_by: w.admin.user },
            { version: 2, statement: NEW_STATEMENT, saved_by: w.other.user },
            { version: 3, statement: null, saved_by: w.other.user },
          ].map((row) => ({ legal_entity_id: w.A.entity, ...row })),
        );

        for (const [who, entity] of [
          [w.admin, w.A.otherEntity],
          [w.adminB, w.B.entity],
        ] as const) {
          await expect(kit.savedStatement(who, entity)).resolves.toStrictEqual(
            NONE,
          );
        }
      }));

    it("makes no new version when the same words are saved again, and none when there was nothing to clear", () =>
      inTx(db, async () => {
        const w = await kit.world();

        await expect(
          kit.saveStatement(w.admin, w.A.entity, ""),
        ).resolves.toMatchObject({
          missionary_statement: null,
          missionary_statement_version: 0,
          changed: false,
        });
        await expect(versions(w.A.tenant)).resolves.toStrictEqual([]);

        await kit.saveStatement(w.admin, w.A.entity, STATEMENT);
        await expect(
          kit.saveStatement(w.other, w.A.entity, `  ${STATEMENT}\n\n`),
        ).resolves.toMatchObject({
          missionary_statement: STATEMENT,
          missionary_statement_version: 1,
          changed: false,
        });
        await expect(versions(w.A.tenant)).resolves.toHaveLength(1);
      }));

    it("leaves a record that names the versions, with a digest of the words and of the reason and neither text", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await kit.saveStatement(w.admin, w.A.entity, STATEMENT);
        await kit.saveStatement(w.other, w.A.entity, NEW_STATEMENT);
        await kit.saveStatement(w.other, w.A.entity, NEW_STATEMENT);
        await kit.saveStatement(w.other, w.A.entity, "");

        const audits = await kit.rows(
          "select user_id, resource_type, resource_id, details from public.audit_logs where tenant_id=$1 and action='missionary_gift_statement_set' order by details->>'version', (details->>'changed')::boolean desc",
          [w.A.tenant],
        );

        const digest: unknown = expect.stringMatching(/^[0-9a-f]{64}$/);

        const record = {
          resource_type: "legal_entity",
          resource_id: w.A.entity,
        };

        expect(audits).toStrictEqual([
          {
            ...record,
            user_id: w.admin.user,
            details: {
              assignment_id: w.admin.assignment,
              previous_version: 0,
              version: 1,
              statement_sha256: sha256(STATEMENT),
              changed: true,
              reason_sha256: digest,
            },
          },
          {
            ...record,
            user_id: w.other.user,
            details: {
              assignment_id: w.other.assignment,
              previous_version: 1,
              version: 2,
              statement_sha256: sha256(NEW_STATEMENT),
              changed: true,
              reason_sha256: digest,
            },
          },
          {
            ...record,
            user_id: w.other.user,
            details: {
              assignment_id: w.other.assignment,
              previous_version: 2,
              version: 2,
              statement_sha256: sha256(NEW_STATEMENT),
              changed: false,
              reason_sha256: digest,
            },
          },
          {
            ...record,
            user_id: w.other.user,
            details: {
              assignment_id: w.other.assignment,
              previous_version: 2,
              version: 3,
              statement_sha256: null,
              changed: true,
              reason_sha256: digest,
            },
          },
        ]);

        const commands = await kit.rows(
          "select actor_user_id, status, command_payload, result_summary from public.crm_command_logs where tenant_id=$1 and action='payments.legal_entity.set_missionary_statement'",
          [w.A.tenant],
        );

        expect(commands).toHaveLength(4);

        for (const text of [STATEMENT, NEW_STATEMENT, REASON]) {
          expect(JSON.stringify([audits, commands])).not.toContain(
            JSON.stringify(text).slice(1, -1),
          );
        }
      }));

    it("takes 500 characters, line breaks and signs, exactly as somebody wrote them", () =>
      inTx(db, async () => {
        const w = await kit.world();

        const cases: [string, string][] = [
          ["é".repeat(500), "é".repeat(500)],
          ["😀".repeat(500), "😀".repeat(500)],
          ["First\r\nsecond\rthird", "First\nsecond\nthird"],
          [` \u00A0${"a".repeat(500)}\n `, "a".repeat(500)],
          [
            "<b>All</b> gifts, see https://example.org & more",
            "<b>All</b> gifts, see https://example.org & more",
          ],
          ["One\n\nTwo\tthree", "One\n\nTwo\tthree"],
        ];

        for (const [written, saved] of cases) {
          await expect(
            kit.saveStatement(w.admin, w.A.entity, written),
            written,
          ).resolves.toMatchObject({
            missionary_statement: saved,
            changed: true,
          });
        }
      }));

    it("clears the statement for a field without a sign that anybody can see", () =>
      inTx(db, async () => {
        const w = await kit.world();

        for (const blank of [
          " ",
          "\n \t",
          "\u00A0\u3000",
          "\u200B",
          " \u2060\uFEFF\n\u200D ",
          "\u00AD\u2800\u3164",
          "\u200E",
          null,
        ]) {
          await kit.saveStatement(w.admin, w.A.entity, STATEMENT);
          const { version } = await kit.savedStatement(w.admin, w.A.entity);

          expect(
            outcomeOf(await ask(w, blank, version)),
            JSON.stringify(blank),
          ).toMatchObject({ missionary_statement: null, changed: true });
        }
      }));

    it("takes the same characters for nothing as the settings page and the server do", () =>
      inTx(db, async () => {
        const unseen = await kit.rows(
          `select chr(code) as sign from generate_series(1, 921600) as code
            where code not between 55296 and 57343 and code not between 131072 and 917000
              and private.normalize_safety_text(chr(code)) is null`,
        );

        expect(unseen.length).toBeGreaterThan(4000);

        for (const { sign } of unseen) {
          expect(
            missionaryStatementOf(readText(sign)),
            JSON.stringify(sign),
          ).toBe("");
        }
      }));

    it("refuses more than 500 characters, signs nobody can see, a missing version and a missing reason", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await kit.saveStatement(w.admin, w.A.entity, STATEMENT);

        for (const text of [
          "a".repeat(501),
          "Give\u0007 now",
          "Give\u202E now",
          "Give\u200F now",
          "Give\u2066 now",
          "Give\u061C now",
          "Give\u2028now",
        ]) {
          await expect(
            ask(w, text, 1),
            JSON.stringify(text),
          ).resolves.toMatchObject(INVALID);
        }

        for (const version of [null, -1]) {
          await expect(
            ask(w, NEW_STATEMENT, version),
            String(version),
          ).resolves.toMatchObject(INVALID);
        }

        for (const reason of [null, "", " \u00A0\t", "ab", "a".repeat(501)]) {
          await expect(
            asCaller(db, w.admin, SAVE_SQL, [
              w.A.tenant,
              w.A.entity,
              NEW_STATEMENT,
              1,
              reason,
            ]),
            JSON.stringify(reason),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "missionary_statement_reason_invalid",
          });
        }

        await expect(
          kit.savedStatement(w.admin, w.A.entity),
        ).resolves.toStrictEqual({ text: STATEMENT, version: 1 });
      }));

    it("refuses words with the name of a person who is withheld, however it is written, and tells nobody whom", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await addMissionary(db, w.A, "Táylor Example", {
          level: "restricted",
          alias: "Field team",
        });
        await kit.saveStatement(w.admin, w.A.entity, STATEMENT);

        const records = async () =>
          await kit.rows(
            `select (select count(*)::int from public.audit_logs where tenant_id=$1) as audits,
                    (select count(*)::int from public.crm_command_logs where tenant_id=$1) as commands`,
            [w.A.tenant],
          );

        const before = await records();

        for (const text of [
          "Your gift supports the same work as Taylor Example.",
          "TAYLOR-EXAMPLE and others",
          "Ta\u0301ylor\u00A0Example",
          "Tay\u200Blor\nExample thanks you",
        ]) {
          const refusal = await ask(w, text, 1);
          expect(refusal, text).toMatchObject(NAMES_A_PERSON);
          expect(JSON.stringify(refusal)).not.toMatch(NAMED);
        }

        await expect(records()).resolves.toStrictEqual(before);
        await expect(versions(w.A.tenant)).resolves.toHaveLength(1);
        await expect(
          kit.savedStatement(w.admin, w.A.entity),
        ).resolves.toStrictEqual({ text: STATEMENT, version: 1 });
      }));

    it("takes the name of a person who may be named, the allowed name of one who is withheld, and a name of another organization", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await addMissionary(db, w.A, "Open Worker");
        await addMissionary(db, w.A, "Robin Hidden", {
          level: "restricted",
          alias: "Field team",
        });
        await addMissionary(db, w.B, PERSON, {
          level: "restricted",
          alias: "Field partner",
        });

        for (const text of [
          "Open Worker sends you news.",
          "The Field team sends you news.",
          NAMING_STATEMENT,
        ]) {
          await expect(
            kit.saveStatement(w.admin, w.A.entity, text),
            text,
          ).resolves.toMatchObject({ missionary_statement: text });
          await expect(
            kit.withheldFromDonors(w.admin, w.A.entity),
          ).resolves.toBe(false);
        }
      }));

    it("tells staff that donors don't see a statement with the name of a person who was withheld since", () =>
      inTx(db, async () => {
        const w = await kit.world();

        const taylor = await addMissionary(db, w.A, PERSON, {
          alias: "Field partner",
        });

        await expect(kit.withheldFromDonors(w.admin, w.A.entity)).resolves.toBe(
          false,
        );
        await kit.saveStatement(w.admin, w.A.entity, NAMING_STATEMENT);
        const saved = { text: NAMING_STATEMENT, version: 1 };

        for (const [level, withheld] of [
          ["standard", false],
          ["restricted", true],
          ["standard", false],
        ] as const) {
          await kit.setLevel(taylor, level);
          await expect(
            kit.withheldFromDonors(w.admin, w.A.entity),
          ).resolves.toBe(withheld);
          await expect(
            kit.savedStatement(w.admin, w.A.entity),
          ).resolves.toStrictEqual(saved);
        }

        await kit.setLevel(taylor, "restricted");
        await expect(ask(w, NAMING_STATEMENT, 1)).resolves.toMatchObject(
          NAMES_A_PERSON,
        );
        await expect(
          kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT),
        ).resolves.toMatchObject({ missionary_statement_version: 2 });
        await expect(kit.withheldFromDonors(w.admin, w.A.entity)).resolves.toBe(
          false,
        );
      }));

    it("finds the same names as the check of a Fund's public note, and answers only about the organization that was entered", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await addMissionary(db, w.A, "Táylor Example", {
          level: "restricted",
          alias: "Cedar Tree",
        });
        await addMissionary(db, w.A, "Hope", {
          level: "restricted",
          alias: "Cedar Tree",
        });
        await addMissionary(db, w.B, "Rowan Elsewhere", {
          level: "restricted",
          alias: "Cedar Tree",
        });
        await role(db, null);

        const enter = (tenant: string) =>
          kit.rows("select set_config('app.current_tenant_id',$1,true)", [
            tenant,
          ]);

        const names = (tenant: string, text: string | null) =>
          attempt(db, "select private.names_withheld_worker($1,$2) as r", [
            tenant,
            text,
          ]);

        await enter(w.A.tenant);

        for (const text of [
          "taylor example",
          "By TAYLOR\tEXAMPLE.",
          "Taylor Examples",
          "Example Taylor",
          "Cedar Tree",
          "Hope for all",
          "Rowan Elsewhere",
          "",
          null,
        ]) {
          const note = await attempt(
            db,
            "select private.refuse_worker_name_in_fund($1,null,$2)",
            [w.A.tenant, text],
          );

          await expect(
            names(w.A.tenant, text),
            String(text),
          ).resolves.toMatchObject({ ok: true, rows: [{ r: !note.ok }] });
        }

        await expect(
          names(w.B.tenant, "Rowan Elsewhere"),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await enter("");
        await expect(
          names(w.B.tenant, "Rowan Elsewhere"),
        ).resolves.toMatchObject({ ok: true, rows: [{ r: true }] });
      }));

    it("stays closed to staff without the right, to another organization and to a donor", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await kit.saveStatement(w.admin, w.A.entity, STATEMENT);

        const save = async (who: Staff, tenant: string, entity: string) =>
          await asCaller(db, who, SAVE_SQL, [
            tenant,
            entity,
            NEW_STATEMENT,
            1,
            REASON,
          ]);

        for (const who of [
          await staff(db, w.A, "development"),
          await staff(db, w.A, "member_care"),
          await staff(db, w.A, "mobilizer"),
          w.adminB,
          { ...w.adminB, tenant: w.A.tenant },
          { ...w.giver, tenant: w.A.tenant },
        ]) {
          await expect(
            save(who, w.A.tenant, w.A.entity),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }

        await expect(
          save(w.adminB, w.B.tenant, w.A.entity),
        ).resolves.toMatchObject({
          ok: false,
          code: "P0002",
          message: "legal_entity_not_found",
        });
        await expect(
          kit.savedStatement(w.admin, w.A.entity),
        ).resolves.toStrictEqual({ text: STATEMENT, version: 1 });
        await expect(versions(w.B.tenant)).resolves.toStrictEqual([]);
      }));

    it("asks for the password again before it saves, and changes nothing until then", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await role(db, null);

        const session = await createProviderSession(
          db,
          w.admin.user,
          w.A.tenant,
        );

        await kit.rows(
          "update private.staff_session_proofs set proved_at=clock_timestamp()-interval '10 minutes 1 second' where session_id=$1",
          [session],
        );
        await db.query(
          "select set_config('request.jwt.claims',$1,true), set_config('request.headers',$2,true)",
          [
            JSON.stringify({
              session_id: session,
              sub: w.admin.user,
              role: "authenticated",
            }),
            JSON.stringify({
              "x-asym-tenant": w.A.tenant,
              "x-asym-assignment": w.admin.assignment,
            }),
          ],
        );
        await role(db, "authenticated");
        await expect(
          attempt(db, SAVE_SQL, [w.A.tenant, w.A.entity, STATEMENT, 0, REASON]),
        ).resolves.toMatchObject({
          ok: false,
          code: "42501",
          hint: "FRESH_PROOF_REQUIRED",
        });
        await role(db, null);
        await expect(versions(w.A.tenant)).resolves.toStrictEqual([]);
      }));

    it.each([
      ["nobody had written one before", 0],
      ["there was a statement already", 1],
    ])(
      "lets the first of two people who save at once win when %s",
      async (_, version) =>
        await twoSessions(db, ADMIN_URL ?? "", async (s1, s2, fx) => {
          const first = await staff(db, fx.A, "admin");
          const second = await staff(db, fx.A, "admin");

          const save = (
            session: Client,
            who: Staff,
            text: string,
            expected: number,
          ) =>
            asCaller(session, who, SAVE_SQL, [
              fx.A.tenant,
              fx.A.entity,
              text,
              expected,
              REASON,
            ]);

          if (version > 0) {
            await s1.query("begin");
            outcomeOf(await save(s1, first, STATEMENT, 0));
            await s1.query("commit");
          }

          await s1.query("begin");
          await s2.query("begin");
          outcomeOf(await save(s1, first, NEW_STATEMENT, version));
          const pid = await pidOf(s2);
          const later = save(s2, second, "Other words", version);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query("commit");
          await expect(later).resolves.toMatchObject({
            ok: false,
            code: "40001",
            message: "missionary_statement_changed",
          });
          await s2.query("rollback");

          const saved = await versions(fx.A.tenant);
          expect(saved.at(-1)).toMatchObject({
            version: version + 1,
            statement: NEW_STATEMENT,
          });
        }),
    );

    it("never changes or removes a saved version, and takes no blank or endless one", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await kit.saveStatement(w.admin, w.A.entity, STATEMENT);

        for (const [sql, code] of [
          ["update private.missionary_gift_statements set statement='x'"],
          ["delete from private.missionary_gift_statements"],
          ["truncate private.missionary_gift_statements"],
          ["delete from public.legal_entities where id=$1", "23503"],
          ...["repeat('a',501)", "' '", "''"].map((text) => [
            `insert into private.missionary_gift_statements(tenant_id,legal_entity_id,version,statement,saved_by)
             select tenant_id,legal_entity_id,2,${text},saved_by from private.missionary_gift_statements where legal_entity_id=$1`,
          ]),
        ]) {
          await role(db, null);

          const parameters = sql?.includes("$1") ? [w.A.entity] : [];

          await expect(
            attempt(db, sql ?? "", parameters),
            sql,
          ).resolves.toMatchObject({ ok: false, code: code ?? "23514" });
        }
      }));
  },
);
