import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { givingKit } from "./staff-report-kit";
import { askReport, readReport } from "./staff-report-rows";
import type { ReportDocument, ReportRequest } from "./staff-report-rows";
import { readBoolean, readRow, readRowId, readText } from "./postgres-result";
import {
  ADMIN_URL,
  asCaller,
  attempt,
  IN_MIGRATE_JOB,
  inTx,
  MIGRATIONS,
  person,
  refusal,
  replica,
  role,
  seeded,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import { withAccents } from "../shared/with-accents";

const REPORT =
  "public.staff_giving_report_snapshot(text,date,date,jsonb,integer)";

const LEGACY_LINES = "private.staff_report_legacy_lines(uuid,uuid[])";
const FILE = "20270348010000_al2671_staff_giving_report_snapshot.sql";
const SLICES = ["funds", "missionaries", "donors"] as const;
const NO_ACCESS = "42501 Staff report access is required.";

function money({ completeness, rows, totals }: ReportDocument) {
  return {
    completeness,
    amounts: totals.amounts,
    gifts: totals.gift_count,
    byRow: rows.map(({ amounts, gift_count, id, label }) => ({
      amounts: amounts.map(({ amount_cents, currency, gift_count: gifts }) => ({
        amount_cents,
        currency,
        gifts,
      })),
      gift_count,
      id,
      label,
    })),
  };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "who may read the staff giving report, and whom it names",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const kit = givingKit(db);

    async function regrant(change: { from: string; to: string }) {
      await role(db, null);

      const { definition } = readRow(
        (
          await db.query(
            `SELECT pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS definition`,
          )
        ).rows[0],
      );

      const before = readText(definition);
      expect(before.split(change.from)).toHaveLength(2);
      await db.query(before.replace(change.from, change.to));
    }

    describe("anonymous giving", () => {
      async function givers(side: Side, finance: Staff) {
        await kit.allowOlderGifts();

        const open = await kit.donor(side, { name: "Open Giver" });
        const hidden = await kit.donor(side, { name: "Hidden Posted" });
        const corrected = await kit.donor(side, { name: "Hidden Corrected" });
        const mixed = await kit.donor(side, { name: "Mixed Posted" });
        const legacy = await kit.donor(side, { name: "Hidden Legacy" });

        const prefers = await kit.donor(side, {
          name: "Prefers Anonymity",
          preferences: { defaultAnonymousToRecipient: true },
        });

        await kit.gift(side, open, "2026-02-01", [{ cents: 1 }]);
        await kit.gift(side, hidden, "2026-02-02", [{ cents: 20 }], {
          anonymous: true,
        });

        const later = await kit.gift(side, corrected, "2026-02-03", [
          { cents: 300 },
        ]);

        await kit.succeed(side, finance, later, "anonymity_correction", {
          anonymous: true,
        });
        await kit.gift(side, mixed, "2026-02-04", [{ cents: 4000 }]);
        await kit.gift(side, mixed, "2026-02-05", [{ cents: 50_000 }], {
          anonymous: true,
        });
        await kit.legacyGift(side, legacy, 600_000, { anonymous: true });
        await kit.legacyGift(side, legacy, 7_000_000);
        await kit.legacyGift(side, prefers, 80_000_000);
        await kit.legacyGift(side, null, 900_000_000);

        return { corrected, hidden, legacy, mixed, open, prefers };
      }

      async function viewers(side: Side) {
        const finance = await staff(db, side, "finance");
        const admin = await staff(db, side, "admin");

        const outsideFinance = await db.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1 AND is_tenant_admin",
          [admin.assignment],
        );

        expect(outsideFinance.rowCount).toBe(1);

        return {
          finance,
          admin,
          development: await staff(db, side, "development"),
          memberCare: await staff(db, side, "member_care"),
        };
      }

      it("shows every staff role the same money and the same number of gifts", () =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const { finance, ...others } = await viewers(A);
          await givers(A, finance);

          for (const purpose of ["view", "export"] as const) {
            for (const slice of ["funds", "missionaries"] as const) {
              const request = { slice, purpose };
              const seen = money(await readReport(db, finance, request));

              for (const who of Object.values(others)) {
                expect(money(await readReport(db, who, request))).toEqual(seen);
              }
            }

            const request = { slice: "donors", purpose } as const;
            const seen = await readReport(db, finance, request);

            for (const who of Object.values(others)) {
              const { totals } = await readReport(db, who, request);

              expect([totals.gift_count, totals.amounts]).toEqual([
                seen.totals.gift_count,
                seen.totals.amounts,
              ]);
            }
          }
        }));

      it("names every giver to finance and to an administrator outside finance, and marks the anonymous ones in the file", () =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const { admin, finance } = await viewers(A);
          const people = await givers(A, finance);

          for (const who of [finance, admin]) {
            const view = await readReport(db, who, { slice: "donors" });

            expect(view.rows.map((row) => row.id).toSorted()).toEqual(
              [...Object.values(people), "unassigned"].toSorted(),
            );
            expect(view.rows.some((row) => row.anonymous)).toBe(false);

            const file = await readReport(db, who, {
              slice: "donors",
              purpose: "export",
            });

            expect(
              file.rows
                .filter((row) => row.anonymous)
                .map((row) => row.id)
                .toSorted(),
            ).toEqual(
              Object.values(people)
                .filter((id) => id !== people.open)
                .toSorted(),
            );
          }
        }));

      it.each(["development", "memberCare"] as const)(
        "gathers anonymous gifts in one unnamed group for %s, and carries no trace of who gave them",
        (kind) =>
          inTx(db, async () => {
            const { A } = await seedTwoTenants(db);
            const all = await viewers(A);
            const people = await givers(A, all.finance);

            const rowsFor = async (purpose: "export" | "view") => {
              const { rows, totals } = await readReport(db, all[kind], {
                slice: "donors",
                purpose,
              });

              return {
                donors: totals.donor_count,
                rows: rows.map((row) => [
                  row.id,
                  row.label,
                  row.amounts[0]?.amount_cents,
                  row.gift_count,
                  row.donor_count,
                  row.anonymous,
                ]),
              };
            };

            await expect(rowsFor("view")).resolves.toEqual({
              donors: 3,
              rows: [
                ["unassigned", "Anonymous donor", 980_650_320, 6, 0, false],
                [people.legacy, "Hidden Legacy", 7_000_000, 1, 1, false],
                [people.mixed, "Mixed Posted", 4000, 1, 1, false],
                [people.open, "Open Giver", 1, 1, 1, false],
              ],
            });
            await expect(rowsFor("export")).resolves.toEqual({
              donors: 2,
              rows: [
                ["unassigned", "Anonymous donor", 987_650_320, 7, 0, false],
                [people.mixed, "Mixed Posted", 4000, 1, 1, false],
                [people.open, "Open Giver", 1, 1, 1, false],
              ],
            });

            const namedIn = {
              view: [people.open, people.mixed, people.legacy],
              export: [people.open, people.mixed],
            };

            for (const slice of SLICES) {
              for (const purpose of ["view", "export"] as const) {
                const raw = JSON.stringify(
                  (await askReport(db, all[kind], { slice, purpose })).rows,
                );

                const named =
                  slice === "donors" ? namedIn[purpose] : ([] as string[]);

                for (const id of Object.values(people)) {
                  expect(raw.includes(id), `${slice} ${purpose} ${id}`).toBe(
                    named.includes(id),
                  );
                }

                for (const name of [
                  "Hidden Posted",
                  "Hidden Corrected",
                  "Prefers Anonymity",
                ]) {
                  expect(raw).not.toContain(name);
                }
              }
            }
          }),
      );

      it("does not say so when a search finds a withheld name", () =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const { development, finance } = await viewers(A);
          await givers(A, finance);

          for (const search of [
            "hidden posted",
            withAccents("hidden posted"),
          ]) {
            const request = { slice: "donors", search } as const;

            expect((await readReport(db, finance, request)).rows).toHaveLength(
              1,
            );
            await expect(
              readReport(db, development, request),
            ).resolves.toMatchObject({
              rows: [],
              totals: {
                gift_count: 0,
                donor_count: 0,
                row_count: 0,
                amounts: [],
              },
            });
          }
        }));

      it("treats a holder of the contribution settings who is neither finance nor an administrator as any other staff", () =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const { development, finance } = await viewers(A);
          await givers(A, finance);

          const plain = await askReport(db, development, { slice: "donors" });
          await regrant({
            from: "('staff_development', 'web_studio.publish')",
            to: "('staff_development', 'contributions.manage_settings')",
          });

          expect(
            readBoolean(
              readRow(
                (
                  await db.query(
                    `SELECT 'contributions.manage_settings' = ANY (authz.assignment_capabilities($1)) AS held`,
                    [development.assignment],
                  )
                ).rows[0],
              ).held,
            ),
          ).toBe(true);
          await expect(
            askReport(db, development, { slice: "donors" }),
          ).resolves.toEqual(plain);
        }));

      it("agrees, gift by gift, with the rule every other contribution reader uses", () =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const { development, finance } = await viewers(A);
          await givers(A, finance);
          const gifts: { anonymous: boolean; giver: string }[] = [];

          for (const intake of [null, false, true]) {
            for (const posted of [null, false, true]) {
              for (const correction of posted === null
                ? [null]
                : [null, false, true]) {
                const name = `Case ${intake} ${posted} ${correction}`;
                const giver = await kit.donor(A, { name });

                const donation = await kit.legacyGift(A, giver, 100, {
                  anonymous: intake ?? undefined,
                });

                if (posted !== null) {
                  const gift = await kit.gift(
                    A,
                    giver,
                    "2026-02-15",
                    [{ cents: 100 }],
                    { anonymous: posted, donation },
                  );

                  if (correction !== null) {
                    await kit.succeed(
                      A,
                      finance,
                      gift,
                      "anonymity_correction",
                      {
                        anonymous: correction,
                      },
                    );
                  }
                }

                const ruled = await db.query(
                  "SELECT private.contribution_is_anonymous($1, $2, $3) AS anonymous",
                  [A.tenant, donation, intake],
                );

                gifts.push({
                  anonymous: readBoolean(readRow(ruled.rows[0]).anonymous),
                  giver,
                });
              }
            }
          }

          const { rows } = await readReport(db, development, {
            slice: "donors",
          });

          const named = new Set(rows.map((row) => row.id));

          expect(gifts).toHaveLength(21);
          expect(new Set(gifts.map((gift) => gift.anonymous)).size).toBe(2);
          expect(
            gifts.map(({ giver }) => ({ anonymous: !named.has(giver), giver })),
          ).toEqual(gifts);
        }));
    });

    describe("worker names", () => {
      async function namedWorker(
        side: Side,
        values: {
          name: string;
          alias?: string | null;
          level: "high_risk" | "restricted" | "sensitive" | "standard";
        },
      ) {
        await role(db, null);
        const party = randomUUID();
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
          [party, side.tenant, values.name],
        );

        const workerId = readRowId(
          (
            await db.query(
              `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
               VALUES ($1, $2, $3) RETURNING id`,
              [side.tenant, side.entity, party],
            )
          ).rows[0],
        );

        await replica(
          db,
          `UPDATE public.parties
              SET public_alias = $2, security_level = $3, security_level_source = 'manual'
            WHERE id = $1`,
          [party, values.alias ?? null, values.level],
        );

        return workerId;
      }

      it("come from the Party for a worker with no login or a former one, and only from the public alias at the two protected levels", () =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const giver = await kit.donor(A, { name: "Ada Giver" });

          const former = await person(db, A, {
            worker: true,
            partyName: "Former Worker",
          });

          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active, revoked_at)
             VALUES ($1, $2, 'missionary', false, now())`,
            [former.user, A.tenant],
          );

          const workers: [string, string][] = [
            [readText(former.worker), "Former Worker"],
            [
              await namedWorker(A, {
                name: " Imported Worker ",
                level: "standard",
              }),
              "Imported Worker",
            ],
            [
              await namedWorker(A, {
                name: "Sensitive Name",
                level: "sensitive",
              }),
              "Sensitive Name",
            ],
            [
              await namedWorker(A, { name: " ", level: "standard" }),
              "Name not set",
            ],
            [
              await namedWorker(A, {
                name: "Secret One",
                alias: "River team",
                level: "restricted",
              }),
              "River team",
            ],
            [
              await namedWorker(A, { name: "Secret Two", level: "restricted" }),
              "Name withheld",
            ],
            [
              await namedWorker(A, {
                name: "Secret Three",
                alias: "Harbor team",
                level: "high_risk",
              }),
              "Harbor team",
            ],
            [
              await namedWorker(A, { name: "Secret Four", level: "high_risk" }),
              "Name withheld",
            ],
          ];

          await kit.gift(
            A,
            giver,
            "2026-02-01",
            workers.map(([missionary], n) => ({ cents: 100 - n, missionary })),
          );

          for (const kind of ["finance", "admin", "development"] as const) {
            const who = await staff(db, A, kind);

            for (const purpose of ["view", "export"] as const) {
              const report = await readReport(db, who, {
                slice: "missionaries",
                purpose,
              });

              expect(report.rows.map((row) => [row.id, row.label])).toEqual(
                workers,
              );
              expect(JSON.stringify(report)).not.toContain("Secret");
            }

            for (const search of ["secret", withAccents("secret")]) {
              const found = await readReport(db, who, {
                slice: "missionaries",
                search,
              });

              expect(found.rows, "a search cannot test a hidden name").toEqual(
                [],
              );
            }
          }
        }));

      it("say when the worker cannot be read, and an export is refused even when a search hides that row", () =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const finance = await staff(db, A, "finance");
          const giver = await kit.donor(A, { name: "Ada Giver" });
          const gift = await kit.legacyGift(A, giver, 500);
          const missing = randomUUID();
          await kit.correctLegacy(A, gift, {
            fundId: missing,
            missionaryId: missing,
          });

          for (const [slice, label] of [
            ["funds", "Unnamed fund"],
            ["missionaries", "Unnamed missionary"],
          ] as const) {
            const { completeness, rows } = await readReport(db, finance, {
              slice,
            });

            expect(rows).toMatchObject([{ id: missing, label }]);
            expect(completeness).toMatchObject({
              within_limit: true,
              unresolved_reference_count: 1,
            });

            for (const filter of [{}, { search: "another name" }]) {
              expect(
                refusal(
                  await askReport(db, finance, {
                    slice,
                    purpose: "export",
                    ...filter,
                  }),
                ),
              ).toBe("55000 report_reference_unresolved");
            }
          }
        }));
    });

    describe("access", () => {
      it("is the caller's own organization, whatever another one holds", () =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const own = await staff(db, A, "finance");
          const theirs = await staff(db, B, "finance");
          await kit.gift(A, await kit.donor(A), "2026-02-01", [{ cents: 11 }]);
          await kit.gift(B, await kit.donor(B), "2026-02-01", [{ cents: 22 }]);

          for (const [who, cents] of [
            [own, 11],
            [theirs, 22],
          ] as const) {
            for (const slice of SLICES) {
              expect(
                (await readReport(db, who, { slice })).totals.amounts,
              ).toEqual([{ currency: "usd", amount_cents: cents }]);
            }
          }

          const fund = { slice: "funds", fundId: A.fund } as const;
          expect((await readReport(db, own, fund)).rows).toHaveLength(1);
          expect((await readReport(db, theirs, fund)).rows).toEqual([]);

          expect(
            refusal(
              await askReport(
                db,
                own,
                { slice: "funds" },
                {
                  "x-asym-tenant": B.tenant,
                  "x-asym-assignment": own.assignment,
                },
              ),
            ),
            "an assignment of one organization in a request for another",
          ).toBe(NO_ACCESS);
          expect(
            refusal(
              await askReport(
                db,
                own,
                { slice: "funds" },
                {
                  "x-asym-tenant": B.tenant,
                  "x-asym-assignment": theirs.assignment,
                },
              ),
            ),
            "someone else's assignment",
          ).toBe(NO_ACCESS);
        }));

      it("is refused to a donor, a worker and a former staff member", () =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);

          async function member(kind: "donor" | "missionary") {
            await role(db, null);
            const user = randomUUID();
            seeded.users.push(user);
            await db.query(
              "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $1::uuid::text || '@example.test', now())",
              [user],
            );

            const assignment = readRowId(
              (
                await db.query(
                  `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
                   VALUES ($1, $2, $3, true) RETURNING id`,
                  [user, A.tenant, kind],
                )
              ).rows[0],
            );

            return { user, assignment, tenant: A.tenant };
          }

          const former = await staff(db, A, "finance");
          await db.query(
            "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
            [former.assignment],
          );

          for (const who of [
            await member("donor"),
            await member("missionary"),
            former,
          ]) {
            expect(refusal(await askReport(db, who, { slice: "funds" }))).toBe(
              NO_ACCESS,
            );
          }
        }));

      it.each(["anon", "service_role", "tenant_guard"])(
        "is not granted to %s",
        (name) =>
          inTx(db, async () => {
            await role(db, name);

            expect(
              refusal(
                await attempt(
                  db,
                  "SELECT public.staff_giving_report_snapshot('funds')",
                ),
              ),
            ).toBe(
              "42501 permission denied for function staff_giving_report_snapshot",
            );
          }),
      );

      it.each([
        {
          capability: "admin.reports.view",
          purpose: "view",
          message: NO_ACCESS,
        },
        { capability: "admin.crm.manage", purpose: "view", message: NO_ACCESS },
        {
          capability: "admin.gifts.manage",
          purpose: "members",
          message: "42501 Gift management access is required.",
        },
      ] as const)(
        "needs $capability for $purpose",
        ({ capability, purpose, message }) =>
          inTx(db, async () => {
            const { A } = await seedTwoTenants(db);
            const who = await staff(db, A, "development");
            const request: ReportRequest = { slice: "funds", purpose };

            expect((await askReport(db, who, request)).ok).toBe(true);
            await regrant({
              from: `('staff_base', '${capability}')`,
              to: "('staff_base', 'admin.dashboard.access')",
            });
            expect(refusal(await askReport(db, who, request))).toBe(message);
          }),
      );

      it.each([
        [
          "an unknown slice",
          "SELECT public.staff_giving_report_snapshot('all')",
        ],
        ["no slice", "SELECT public.staff_giving_report_snapshot(NULL)"],
        ...[
          '{"tenantId":"x"}',
          '{"search":4}',
          "[]",
          '{"purpose":"audit"}',
          '{"fundKind":"project"}',
          '{"fundId":"x"}',
        ].map((filters) => [
          `filters ${filters}`,
          `SELECT public.staff_giving_report_snapshot('funds', NULL, NULL, '${filters}')`,
        ]),
        ...['{"fundKind":"organization"}', '{"purpose":"members"}'].map(
          (filters) => [
            `donors by ${filters}`,
            `SELECT public.staff_giving_report_snapshot('donors', NULL, NULL, '${filters}')`,
          ],
        ),
      ])("refuses %s", (_name, sql) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const who = await staff(db, A, "finance");

          expect((await asCaller(db, who, sql)).code).toBe("22023");
        }),
      );
    });

    describe("the functions themselves", () => {
      async function catalog(name: string) {
        await role(db, null);

        return readRow(
          (
            await db.query(
              `SELECT p.prosecdef, p.provolatile, p.proparallel, p.proconfig,
                      pg_catalog.pg_get_userbyid(p.proowner)::text AS owner,
                      pg_catalog.pg_get_function_result(p.oid) AS result,
                      ARRAY(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                                        ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END
                              FROM pg_catalog.aclexplode(p.proacl) AS a
                             WHERE a.privilege_type = 'EXECUTE'
                             ORDER BY 1) AS executors
                 FROM pg_catalog.pg_proc AS p
                WHERE p.oid = $1::regprocedure`,
              [name],
            )
          ).rows[0],
        );
      }

      it("are STABLE, owned by postgres, with an empty search path and no needless grant", () =>
        inTx(db, async () => {
          await expect(catalog(REPORT)).resolves.toEqual({
            prosecdef: true,
            provolatile: "s",
            proparallel: "u",
            proconfig: ['search_path=""', "plan_cache_mode=force_custom_plan"],
            owner: "postgres",
            result: "json",
            executors: ["authenticated", "postgres"],
          });

          const lines = await catalog(LEGACY_LINES);

          expect(lines).toMatchObject({
            prosecdef: false,
            provolatile: "s",
            proparallel: "u",
            proconfig: ['search_path=""'],
            owner: "postgres",
            executors: ["postgres"],
          });
        }));

      it("go, with the policy rows they came with, when the migration is rolled back, and come back the same", () =>
        inTx(db, async () => {
          const read = (file: string) =>
            readFileSync(path.join(MIGRATIONS, file), "utf-8").replaceAll(
              /^(?:BEGIN|COMMIT);$/gm,
              "",
            );

          async function state() {
            return readRow(
              (
                await db.query(
                  `SELECT (SELECT md5(string_agg(p.oid::regprocedure::text || pg_get_functiondef(p.oid)
                                       || COALESCE(p.proacl::text, '') || p.proowner, E'\\n'
                                       ORDER BY p.oid::regprocedure::text COLLATE "C"))
                             FROM pg_catalog.pg_proc AS p
                             JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
                            WHERE n.nspname IN ('public', 'private', 'authz') AND p.prokind = 'f'
                              AND p.proname NOT IN ('staff_giving_report_snapshot', 'staff_report_legacy_lines'))
                            AS other_functions,
                          (SELECT md5(string_agg(to_jsonb(f)::text, E'\\n'
                                       ORDER BY f.record_type, f.field_key, f.surface, f.tenant_id))
                             FROM public.field_policies AS f
                            WHERE NOT (f.record_type = 'crm_report_groups' AND f.field_key = 'currency'))
                            AS other_policies,
                          (SELECT count(*)::int FROM public.field_policies AS f
                            WHERE f.record_type = 'crm_report_groups' AND f.field_key = 'currency') AS policies,
                          to_regprocedure($1) IS NOT NULL AS report,
                          to_regprocedure($2) IS NOT NULL AS legacy_lines`,
                  [REPORT, LEGACY_LINES],
                )
              ).rows[0],
            );
          }

          const before = await state();
          const report = await catalog(REPORT);

          expect(before).toMatchObject({
            policies: 5,
            report: true,
            legacy_lines: true,
          });

          await db.query(read(`rollback_${FILE}`));
          await expect(state()).resolves.toEqual({
            ...before,
            policies: 0,
            report: false,
            legacy_lines: false,
          });

          await db.query(read(FILE));
          await expect(state()).resolves.toEqual(before);
          await expect(catalog(REPORT)).resolves.toEqual(report);
        }));
    });
  },
);
