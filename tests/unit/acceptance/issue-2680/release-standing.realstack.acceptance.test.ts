import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { MOST_ASKED } from "@asym/api/donate/guest/giving-accepted";

import {
  GIVING_LIST_LINK_CASES,
  givingListHref,
} from "./giving-list-link-cases";
import { ADMIN_URL, IN_MIGRATE_JOB, asRole, lit } from "./harness";
import {
  ADMITTED_PATHS,
  REFUSED_PATHS,
  admissionIds,
  insertRelease,
  releaseFor,
  seedAdmission,
} from "./public-admission-fixture";
import { claimSql, setProofsSql } from "../issue-2676/site-fixture";

import type { Seeded } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const standingRow = z.strictObject({
  release_id: z.string(),
  served: z.boolean(),
  fund_unavailable: z.boolean(),
  giving_list_empty: z.boolean(),
  subject_giving_off: z.boolean(),
});

const GIVE = "/#support-our-ministry";

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-65: Web Studio is told whether visitors get a live page and can give on it (real database, rolled back)",
  { timeout: 120_000 },
  () => {
    const id = admissionIds();

    const people = {
      editorA: randomUUID(),
      editorB: randomUUID(),
      editorS: randomUUID(),
      workerA: randomUUID(),
    };

    const assignments = {
      editorA: randomUUID(),
      editorB: randomUUID(),
      editorS: randomUUID(),
      workerA: randomUUID(),
    };

    const tenantOf = {
      editorA: id.TA,
      editorB: id.TB,
      editorS: id.TS,
      workerA: id.TA,
    };

    type Person = keyof typeof people;

    const pathOf = new Map<string, { host: string; path: string }>();
    let db: Client;
    let seeded: Seeded;

    const caller = (person: Person) => ({
      sub: person,
      headers: {
        "x-asym-tenant": tenantOf[person],
        "x-asym-assignment": assignments[person],
        "x-asym-live-fund-links": "1",
      },
    });

    const uuids = (ids: readonly string[]) =>
      `array[${ids.map((value) => lit(value)).join(",")}]::uuid[]`;

    const standing = (
      ids: readonly string[],
      person: Person = "editorA",
      tenant = tenantOf[person],
    ) =>
      asRole(db, people)(
        "authenticated",
        caller(person),
        `select * from public.web_studio_release_standing(${lit(tenant)}, ${uuids(ids)}) order by release_id`,
      );

    async function standingOf(release: string) {
      const answer = await standing([release]);

      expect(answer).toMatchObject({ code: null });

      return standingRow.optional().parse(answer.rows[0]);
    }

    async function admitted(host: string, path: string) {
      const answer = await asRole(db, {})(
        "anon",
        { headers: { "x-asym-live-fund-links": "1" } },
        `select release_id from public.admit_public_request_v2(${lit(host)}, ${lit(path)})`,
      );

      expect(answer).toMatchObject({ code: null });

      return answer.rows[0]?.release_id ?? null;
    }

    async function publish(
      path: string,
      page: Partial<Parameters<typeof insertRelease>[2]> = {},
      host: string = id.hosts.a,
    ) {
      const release = await insertRelease(db, id, {
        tenant: id.TA,
        site: id.sites.a,
        kind: "page",
        ...page,
        path,
      });

      pathOf.set(release, { host, path });

      return release;
    }

    async function aside(run: () => Promise<void>) {
      const lasting = [...pathOf];
      await db.query("savepoint aside");

      try {
        await run();
      } finally {
        await db.query("rollback to savepoint aside");
        pathOf.clear();

        for (const [release, at] of lasting) {
          pathOf.set(release, at);
        }
      }
    }

    async function writeInto(
      release: string,
      body: Parameters<typeof insertRelease>[2]["body"],
    ) {
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.site_releases set body = $2::jsonb where id = $1",
        [release, JSON.stringify(body)],
      );
      await db.query("set local session_replication_role = origin");
    }

    async function connectPayments() {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.payment_account_bindings
           (tenant_id, legal_entity_id, version, status, provider_account_ref, livemode, activated_at)
         values ($1, $1, 1, 'active', 'acct_standing_test', false, now())`,
        [id.TA],
      );
      await db.query("set local session_replication_role = origin");
    }

    async function entityWithoutPayments() {
      const entity = randomUUID();
      await db.query(
        `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         values ($1, $2, 'No payments', 'US', 'usd', 'No payments')`,
        [entity, id.TA],
      );

      return entity;
    }

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("begin");
      seeded = await seedAdmission(db, id);

      for (const person of [
        "editorA",
        "editorB",
        "editorS",
        "workerA",
      ] as const) {
        await db.query("insert into auth.users (id, email) values ($1, $2)", [
          people[person],
          `standing-${people[person]}@example.test`,
        ]);
        await db.query("delete from authz.memberships where user_id = $1", [
          people[person],
        ]);
        await db.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active)
           values ($1, $2, $3, $4, $5, true)`,
          [
            assignments[person],
            people[person],
            tenantOf[person],
            ...(person === "workerA"
              ? ["missionary", null]
              : ["staff", "development"]),
          ],
        );
      }

      for (const path of [...ADMITTED_PATHS, ...REFUSED_PATHS]) {
        if (path !== "/withdrawn") {
          pathOf.set(releaseFor(seeded.releases, path), {
            host: id.hosts.a,
            path,
          });
        }
      }

      pathOf.set(releaseFor(seeded.releases, "inactive /"), {
        host: id.hosts.inactive,
        path: "/",
      });
    });

    afterAll(async () => {
      await db?.query("rollback").catch(() => undefined);
      await db?.end();
    });

    it.each([
      ["a closed fund it is about", "/p-closed", true],
      ["a hidden fund it names", "/f-hidden", false],
    ])(
      "says a live page with %s is served, and that a fund on it takes no gifts",
      async (_name, path, isSubject) => {
        const release = releaseFor(seeded.releases, path);
        await expect(admitted(id.hosts.a, path)).resolves.toBe(release);
        await expect(standingOf(release)).resolves.toEqual({
          release_id: release,
          served: true,
          fund_unavailable: true,
          giving_list_empty: false,
          subject_giving_off: isSubject,
        });
      },
    );

    it("follows a fund that only a button's full address names, closed and opened again, without a republish", async () => {
      await aside(async () => {
        const release = await publish("/button", {
          body: {
            blocks: [
              {
                buttonHref: `https://${id.hosts.a}/checkout?fund_id=${id.funds.open}`,
              },
            ],
          },
        });

        const say = async (active: boolean) => {
          await db.query(
            "update public.funds set is_active = $2 where id = $1",
            [id.funds.open, active],
          );
          await expect(standingOf(release)).resolves.toMatchObject({
            served: true,
            fund_unavailable: !active,
          });
        };

        await say(true);
        await say(false);
        await say(true);
      });
    });

    it("says giving is off on the page of a person or a project while checkout takes no gift for them, and on no other page", async () => {
      await aside(async () => {
        const about = {
          person: {
            release: await publish("/about-person", {
              subject: { kind: "missionary", worker: id.workers.ok },
            }),
            target: { missionary_id: id.workers.ok },
          },
          project: {
            release: await publish("/about-project", {
              subject: { kind: "project", fund: id.funds.open },
            }),
            target: { fund_id: id.funds.open },
          },
        };

        const naming = await publish("/names-both", {
          workers: [id.workers.ok],
          funds: [id.funds.open],
        });

        const check = async (open: Record<keyof typeof about, boolean>) => {
          for (const name of ["person", "project"] as const) {
            const { release, target } = about[name];

            await expect(standingOf(release), name).resolves.toEqual({
              release_id: release,
              served: true,
              fund_unavailable: false,
              giving_list_empty: false,
              subject_giving_off: !open[name],
            });

            const checkout = await asRole(db, {})(
              "anon",
              {},
              `select recipient_name from public.checkout_giving_config(${lit(id.hosts.a)},
                 ${lit(JSON.stringify([target]))}::jsonb, 'website', null)`,
            );

            expect(checkout, name).toMatchObject({ code: null });
            expect(checkout.rows, name).toHaveLength(open[name] ? 1 : 0);
          }

          await expect(standingOf(naming)).resolves.toMatchObject({
            subject_giving_off: false,
          });
        };

        await check({ person: false, project: false });
        await connectPayments();
        await check({ person: true, project: true });

        const entity = await entityWithoutPayments();
        await db.query(
          "update public.funds set legal_entity_id = $2 where id = $1",
          [id.funds.open, entity],
        );
        await check({ person: true, project: false });
      });
    });

    it("AL-2671 FR-180: says giving is off on a page whose link opens checkout for a person or a fund while checkout takes no gift for them, however the link is written", async () => {
      await aside(async () => {
        const fund = `/checkout?fund_id=${id.funds.open}`;
        const person = `/checkout?missionary_id=${id.workers.ok}`;
        const button = (buttonHref: string) => ({ blocks: [{ buttonHref }] });

        const nobody = id.workers.dnp;
        const noFund = randomUUID();

        const publishEach = async (links: Record<string, string>) => {
          const releases: Record<string, string> = {};

          for (const [name, query] of Object.entries(links)) {
            releases[name] = await publish(`/give-${name}`, {
              body: button(`/checkout?${query}`),
            });
          }

          return releases;
        };

        const toFund = {
          ...(await publishEach({
            "other-name": `fund_id=${id.funds.open}&worker_id=${nobody}&WorkerId=${nobody}`,
            "no-person": `missionary_id=somebody&workerId=${nobody}&fund_id=${id.funds.open}`,
            "first-fund": `fund_id=${id.funds.open}&fund_id=${noFund}&fund_id=${id.funds.closed}`,
            "coded-fund": `fund%5Fid=+${id.funds.open.toUpperCase()}%20#give`,
          })),
          button: await publish("/give-button", { body: button(fund) }),
          hero: await publish("/give-hero", {
            body: { blocks: [{ primaryCtaHref: `${fund}&amount=50` }] },
          }),
          address: await publish("/give-address", {
            body: button(`HTTPS://${id.hosts.a}${fund}`),
          }),
          text: await publish("/give-text", {
            body: { root: { children: [{ fields: { url: fund } }] } },
          }),
        };

        const toPerson = {
          ...(await publishEach({
            "first-name": `workerId=${nobody}&missionary_id=${id.workers.ok}`,
            "second-name": `missionary_id=&workerId=${id.workers.ok}&worker_id=${nobody}`,
            "first-person": `missionary_id=${id.workers.ok}&missionary_id=${nobody}&missionary_id=${randomUUID()}`,
          })),
          button: await publish("/give-person", { body: button(person) }),
          both: await publish("/give-both", {
            body: button(`${fund}&workerId=${id.workers.ok}`),
          }),
        };

        const other = {
          words: await publish("/give-named", { body: { title: fund } }),
          partner: await publish("/give-partner", {
            body: button(`https://partner.example${fund}`),
          }),
          ...(await publishEach({
            "unread-name": `worker_id=${nobody}&fundId=${noFund}`,
            "no-ids": "missionary_id=somebody&fund_id=something",
          })),
          empty: await publish("/give-anyone", { body: button("/checkout") }),
          page: await publish("/give-read", {
            body: button(`/team/checkout?fund_id=${id.funds.open}`),
          }),
        };

        const check = async (open: { fund: boolean; person: boolean }) => {
          for (const [pages, off] of [
            [toFund, !open.fund],
            [toPerson, !open.person],
            [other, false],
          ] as const) {
            for (const [name, release] of Object.entries(pages)) {
              await expect(standingOf(release), name).resolves.toEqual({
                release_id: release,
                served: true,
                fund_unavailable: false,
                giving_list_empty: false,
                subject_giving_off: off,
              });
            }
          }
        };

        await check({ fund: false, person: false });
        await connectPayments();
        await check({ fund: true, person: true });
        await db.query(
          "update public.funds set legal_entity_id = $2 where id = $1",
          [id.funds.open, await entityWithoutPayments()],
        );
        await check({ fund: false, person: true });
      });
    });

    it.each([
      ["a person nobody reviewed", "/w-unreviewed"],
      ["a person who may not be published", "/w-dnp"],
      ["a restricted person on a listed page", "/w-restricted-listed"],
      ["a worker who is no longer there", "/w-missing"],
      ["another organization's fund", "/f-foreign"],
      ["an inactive Site", "inactive /"],
    ])("says a live page with %s is not served", async (_name, path) => {
      await expect(
        standingOf(releaseFor(seeded.releases, path)),
      ).resolves.toMatchObject({ served: false });
    });

    it("says a page is not served while its Site has no active address, and served from the first one that is, main or not", async () => {
      await aside(async () => {
        const site = randomUUID();
        const host = `late.${id.TA}.example.org`;

        await db.query(
          `insert into public.sites (id, tenant_id, name, is_default, status)
           values ($1, $2, 'Late', false, 'active')`,
          [site, id.TA],
        );
        const release = await publish("/late", { site }, host);

        await expect(standingOf(release)).resolves.toMatchObject({
          served: false,
        });
        await db.query(claimSql({ host, tenant: id.TA, site, proofs: 5 }));
        await expect(standingOf(release)).resolves.toMatchObject({
          served: false,
        });
        await db.query(setProofsSql(host, 6));
        await expect(standingOf(release)).resolves.toMatchObject({
          served: true,
        });
        await expect(admitted(host, "/late")).resolves.toBe(release);
      });
    });

    it("agrees with visitor refusal when the website is switched off", async () => {
      await aside(async () => {
        const release = await publish(
          "/switched-off",
          { site: id.sites.a3 },
          id.hosts.a3,
        );

        await db.query(
          "update public.sites set status='inactive' where id=$1",
          [id.sites.a3],
        );
        await expect(
          admitted(id.hosts.a3, "/switched-off"),
        ).resolves.toBeNull();
        await expect(standingOf(release)).resolves.toMatchObject({
          served: false,
        });
      });
    });

    it("answers for every live page what a visitor to its address is answered", async () => {
      await aside(async () => {
        await publish("/about-us", { site: id.sites.a3 }, id.hosts.a3);
        await publish("/a3-only", { site: id.sites.a3 }, id.hosts.a3);
        await publish("/checkout");
        await publish("/spanish", { locale: "es" });
        await publish("/w-highrisk", {
          subject: { kind: "missionary", worker: id.workers.highRisk },
        });
        await publish("/w-highrisk-link", {
          reach: "link_only",
          subject: { kind: "missionary", worker: id.workers.highRisk },
        });

        const answer = await standing([...pathOf.keys()]);

        expect(answer).toMatchObject({ code: null });
        expect(answer.rows).toHaveLength(pathOf.size);

        const told = Object.fromEntries(
          answer.rows.map((row) => {
            const at = pathOf.get(String(row.release_id));

            return [`${at?.host}${at?.path}`, row.served];
          }),
        );

        const visited: Record<string, boolean> = {};

        for (const [release, at] of pathOf) {
          visited[`${at.host}${at.path}`] =
            (await admitted(at.host, at.path)) === release;
        }

        expect(told).toEqual(visited);
        expect(new Set(Object.values(told))).toEqual(new Set([true, false]));
        expect(told[`${id.hosts.a3}/about-us`]).toBe(true);
      });
    });

    it.each([
      [
        "person",
        { kind: "missionary", worker: id.workers.dnp } as const,
        "/only-person",
      ],
      [
        "fund",
        { kind: "project", fund: id.funds.foreign } as const,
        "/only-fund",
      ],
    ])(
      "asks about the %s a page is about even when the page's saved lists leave it out, as a visit does",
      async (_name, subject, path) => {
        await aside(async () => {
          await db.query("set local session_replication_role = replica");
          const release = await publish(path, { subject });
          await db.query(
            `update public.site_releases
                set referenced_worker_ids = '{}', referenced_fund_ids = '{}'
              where id = $1`,
            [release],
          );
          await db.query("set local session_replication_role = origin");

          await expect(admitted(id.hosts.a, path)).resolves.toBeNull();
          await expect(standingOf(release)).resolves.toMatchObject({
            served: false,
          });
        });
      },
    );

    it("AL-2671 FR-167: says a page already live at an address the donor app keeps is not served, and its withdrawal still goes through", async () => {
      await aside(async () => {
        for (const path of ["/operator", "/choose-organization/start"]) {
          const release = await publish(path);

          await expect(standingOf(release), path).resolves.toMatchObject({
            served: false,
          });
          await expect(admitted(id.hosts.a, path), path).resolves.toBeNull();

          const { rows } = await db.query<{ doc_id: string }>(
            "select doc_id from public.site_release_heads where release_id = $1",
            [release],
          );

          await expect(
            asRole(db, people)(
              "authenticated",
              caller("editorA"),
              `select public.withdraw_site_release(${lit(id.TA)}, ${lit(id.sites.a)}, 'page',
                 ${lit(z.string().parse(rows[0]?.doc_id))}, 'en', 'Moving this page', ${lit(release)}) ->> 'withdrawn_release_id' as withdrawn`,
            ),
            path,
          ).resolves.toMatchObject({
            code: null,
            rows: [{ withdrawn: release }],
          });
        }
      });
    });

    describe("the giving section of the home page", () => {
      const givingFund = async (person: Person = "editorA", tenant = id.TA) => {
        const answer = await asRole(db, people)(
          "authenticated",
          caller(person),
          `select * from public.web_studio_organization_giving_fund(${lit(tenant)})`,
        );

        expect(answer).toMatchObject({ code: null });

        return answer.rows;
      };

      async function listed() {
        const answer = await asRole(db, {})(
          "anon",
          {},
          `select f.id
             from public.list_public_organization_funds(${lit(id.hosts.a)})
                  with ordinality as f(id, name, public_note, place)
            cross join lateral public.checkout_giving_config(${lit(id.hosts.a)},
              jsonb_build_array(jsonb_build_object('fund_id', f.id)), 'website', null) as c
            where f.place <= ${MOST_ASKED}`,
        );

        expect(answer).toMatchObject({ code: null });

        return answer.rows.length > 0;
      }

      it("says a page leads to an empty one until a fund is open, listed and able to take gifts, as the visitor's list does", async () => {
        await aside(async () => {
          const linking = {
            path: await publish("/give-path", {
              body: { blocks: [{ primaryCtaHref: GIVE }] },
            }),
            address: await publish("/give-address", {
              body: {
                content: {
                  root: {
                    children: [
                      { fields: { url: `https://${id.hosts.a}${GIVE}` } },
                    ],
                  },
                },
              },
            }),
          };

          const other = {
            none: await publish("/give-none"),
            words: await publish("/give-words", {
              body: { title: `Give at "${GIVE}" today` },
            }),
            elsewhere: await publish("/give-elsewhere", {
              body: {
                blocks: [{ buttonHref: `https://partner.example${GIVE}` }],
              },
            }),
          };

          const check = async (open: boolean) => {
            for (const [name, release] of Object.entries(linking)) {
              await expect(standingOf(release), name).resolves.toEqual({
                release_id: release,
                served: true,
                fund_unavailable: false,
                giving_list_empty: !open,
                subject_giving_off: false,
              });
            }

            for (const [name, release] of Object.entries(other)) {
              await expect(standingOf(release), name).resolves.toMatchObject({
                giving_list_empty: false,
              });
            }

            await expect(givingFund()).resolves.toEqual([
              { fund_id: open ? id.funds.open : null },
            ]);
            await expect(listed()).resolves.toBe(open);
          };

          await check(false);
          await connectPayments();
          await check(true);

          for (const [column, shut, back] of [
            ["is_active", "false", "true"],
            ["public_visibility", "'direct_link_only'", "'listed'"],
            ["public_visibility", "'hidden'", "'listed'"],
          ] as const) {
            await db.query(
              `update public.funds set ${column} = ${shut} where id = $1`,
              [id.funds.open],
            );
            await check(false);
            await db.query(
              `update public.funds set ${column} = ${back} where id = $1`,
              [id.funds.open],
            );
          }

          await check(true);
        });
      });

      it("AL-2671 FR-168: knows a link to it by the address it opens, as the check before a publish does", async () => {
        await aside(async () => {
          const home = releaseFor(seeded.releases, "/");
          const told: Record<string, boolean> = {};
          const expected: Record<string, boolean> = {};

          for (const [
            index,
            { href, page, opens },
          ] of GIVING_LIST_LINK_CASES.entries()) {
            const field = ["primaryCtaHref", "buttonHref", "url"][index % 3];
            const written = givingListHref(href, id.hosts.a);

            const body = {
              blocks: [{ [z.string().parse(field)]: written }],
            };

            let release = home;

            if (page === "/") {
              await writeInto(home, body);
            } else {
              release = await publish(`/link-${index}`, { body });
            }

            const stands = await standingOf(release);

            told[`${href} on ${page}`] = stands?.giving_list_empty ?? false;
            expected[`${href} on ${page}`] = opens;
          }

          expect(told).toEqual(expected);
        });
      });

      it("AL-2671 FR-168: follows a full link to every active name of the page's own Site, and to no other Site's", async () => {
        await aside(async () => {
          const site = randomUUID();
          const host = `first.${id.TA}.example.org`;
          const second = `second.${id.TA}.example.org`;

          await db.query(
            `insert into public.sites (id, tenant_id, name, is_default, status)
             values ($1, $2, 'Two names', false, 'active')`,
            [site, id.TA],
          );

          for (const name of [host, second]) {
            await db.query(claimSql({ host: name, tenant: id.TA, site }));
          }

          await publish("/", { site }, host);

          const link = async (
            path: string,
            to: string,
            body?: Parameters<typeof insertRelease>[2]["body"],
          ) =>
            await publish(
              path,
              {
                site,
                body: body ?? {
                  blocks: [
                    { buttonHref: `https://${to.toUpperCase()}${GIVE}` },
                  ],
                },
              },
              host,
            );

          for (const [release, empty] of [
            [await link("/to-first", host), true],
            [await link("/to-second", second), true],
            [await link("/to-other-site", id.hosts.a), false],
            [await link("/to-other-organization", id.hosts.b), false],
            [
              await link("/not-a-link", host, {
                label: GIVE,
                url: [GIVE],
                buttonHref: { text: GIVE },
              }),
              false,
            ],
          ] as const) {
            await expect(standingOf(release)).resolves.toMatchObject({
              served: true,
              giving_list_empty: empty,
            });
          }
        });
      });

      it("AL-2671 FR-168: is empty for whoever follows a link to it while no visitor gets the Site's home page", async () => {
        await aside(async () => {
          await connectPayments();

          const linking = await publish("/give-home", {
            body: { blocks: [{ primaryCtaHref: GIVE }] },
          });

          const other = await publish("/give-nothing");
          const home = releaseFor(seeded.releases, "/");

          const check = async (empty: boolean) => {
            await expect(standingOf(linking)).resolves.toMatchObject({
              served: true,
              giving_list_empty: empty,
            });
            await expect(standingOf(other)).resolves.toMatchObject({
              giving_list_empty: false,
            });
            await expect(admitted(id.hosts.a, "/")).resolves.toBe(
              empty ? null : home,
            );
          };

          await check(false);

          await db.query("savepoint home");
          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.site_releases set referenced_worker_ids = array[$2::uuid] where id = $1",
            [home, id.workers.dnp],
          );
          await db.query("set local session_replication_role = origin");
          await check(true);
          await db.query("rollback to savepoint home");

          await db.query(
            "update public.site_release_heads set locale = 'es' where release_id = $1",
            [home],
          );
          await check(true);
          await db.query("rollback to savepoint home");

          await db.query(
            `update public.site_release_heads
                set status = 'withdrawn', release_id = null, withdrawal_cause = 'manual'
              where release_id = $1`,
            [home],
          );
          await check(true);
        });
      });

      it("looks no further down the list than the visitor's page does", async () => {
        await aside(async () => {
          const release = await publish("/give-long-list", {
            body: { blocks: [{ primaryCtaHref: GIVE }] },
          });

          await connectPayments();
          const entity = await entityWithoutPayments();
          await db.query("update public.funds set name = $2 where id = $1", [
            id.funds.open,
            "Z last",
          ]);

          const addFunds = (count: number) =>
            db.query(
              `insert into public.funds
                 (tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility)
               select $1, $2, 'a ' || gen_random_uuid(), true, 'organization', 'listed'
                 from generate_series(1, $3::int)`,
              [id.TA, entity, count],
            );

          await addFunds(MOST_ASKED - 1);
          await expect(listed()).resolves.toBe(true);
          await expect(givingFund()).resolves.toEqual([
            { fund_id: id.funds.open },
          ]);
          await expect(standingOf(release)).resolves.toMatchObject({
            giving_list_empty: false,
          });

          await addFunds(1);
          await expect(listed()).resolves.toBe(false);
          await expect(givingFund()).resolves.toEqual([{ fund_id: null }]);
          await expect(standingOf(release)).resolves.toMatchObject({
            giving_list_empty: true,
          });
        });
      });

      it("tells it to nobody outside the organization, and to no one who cannot edit", async () => {
        await expect(givingFund("editorA")).resolves.toEqual([
          { fund_id: null },
        ]);
        await expect(givingFund("editorB", id.TA)).resolves.toEqual([]);
        await expect(givingFund("editorA", id.TB)).resolves.toEqual([]);
        await expect(givingFund("workerA")).resolves.toEqual([]);
        await expect(
          asRole(db, {})(
            "anon",
            {},
            `select * from public.web_studio_organization_giving_fund(${lit(id.TA)})`,
          ),
        ).resolves.toMatchObject({ code: "42501" });
      });
    });

    it("answers nothing about another organization's page, to a caller who cannot edit, for a withdrawn page or for more than 100", async () => {
      const own = releaseFor(seeded.releases, "/about-us");
      const foreign = releaseFor(seeded.releases, "b /b-only");
      const suspended = releaseFor(seeded.releases, "suspended /");
      const nothing = { code: null, rows: [] };

      await expect(standing([own, foreign, suspended])).resolves.toMatchObject({
        code: null,
        rows: [{ release_id: own }],
      });
      await expect(standing([foreign], "editorB")).resolves.toMatchObject({
        code: null,
        rows: [{ release_id: foreign, served: true }],
      });
      await expect(
        standing([foreign], "editorA", id.TB),
      ).resolves.toMatchObject(nothing);
      await expect(standing([own], "editorB")).resolves.toMatchObject(nothing);
      await expect(standing([own], "workerA")).resolves.toMatchObject(nothing);
      await expect(standing([suspended], "editorS")).resolves.toMatchObject(
        nothing,
      );
      await expect(standing([seeded.navigationRelease])).resolves.toMatchObject(
        nothing,
      );

      const many = (count: number) => [
        own,
        ...Array.from({ length: count - 1 }, () => randomUUID()),
      ];

      await expect(standing(many(100))).resolves.toMatchObject({
        rows: [{ release_id: own }],
      });
      await expect(standing(many(101))).resolves.toMatchObject(nothing);
      await expect(
        asRole(db, {})(
          "anon",
          {},
          `select * from public.web_studio_release_standing(${lit(id.TA)}, ${uuids([own])})`,
        ),
      ).resolves.toMatchObject({ code: "42501" });
      await expect(
        asRole(db, {})(
          "service_role",
          {},
          `select * from public.web_studio_release_standing(${lit(id.TA)}, ${uuids([own])})`,
        ),
      ).resolves.toMatchObject({ code: "42501" });
    });
  },
);
