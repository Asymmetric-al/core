import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { readColumn, readRow, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import * as care from "../issue-2677/sealed-care-fixture";
import * as handover from "../issue-2677/support-handover-fixture";
import { correctionSql, LEVELS } from "../issue-2678/worker-name-sweep.fixture";
import type { Level } from "../issue-2678/worker-name-sweep.fixture";
import { readRows } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest1-harness";
import {
  adminOf,
  erasePerson,
  erasureWorld,
} from "./erased-staff-names-harness";
import {
  protectedPerson,
  withholdLogin,
} from "./remaining-staff-readers-harness";
import type { Protection } from "./remaining-staff-readers-harness";
import {
  AGENT_NAME,
  inCommand,
  leavesRecords,
  runRemainingStaffReaders,
  supportReply,
} from "./retained-author-names-harness";
import { q } from "./staff-names-harness";
import type { StaffNames } from "./staff-names-harness";

const RESTRICTED: Protection = {
  level: "restricted",
  alias: "Birch",
  unpublished: false,
};

const PROTECTIONS = (["restricted", "high_risk"] as const).map((level) => ({
  ...RESTRICTED,
  level,
  shown: "Birch",
}));

const UNPUBLISHED = (["standard", "sensitive"] as const).flatMap((level) =>
  ["Birch", null].map((alias) => ({
    level,
    alias,
    unpublished: true,
    shown: alias ?? "Name withheld",
  })),
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 FR-124: the last staff readers keep a protected or erased person's login name out",
  { timeout: 60_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    beforeEach(() => db.query("begin"));

    afterEach(() => db.query("rollback"));

    afterAll(() => db.end());

    describe("who changed a posted gift", () => {
      async function corrected(f: StaffNames) {
        const o = f.ids.A;
        const gift = randomUUID();
        const line = randomUUID();
        await role(db, null);
        await db.query(
          "update public.profiles set first_name = 'Real', last_name = 'Ledger' where user_id = $1",
          [o.staff.finance.user],
        );
        await db.query(correctionSql(o, "standard", gift, line).join(";\n"));

        const change = { designation: "Corrected", lineId: line };

        const said = await asCaller(
          db,
          {
            user: o.staff.finance.user,
            assignment: o.staff.finance.membership,
            tenant: o.tenant,
          },
          "select public.apply_posted_gift_item($1, gen_random_uuid(), 'designation_correction', $2::jsonb, 0, 'A correction', true) as r",
          [gift, JSON.stringify(change)],
        );

        expect(said.ok, said.message).toBe(true);

        return async () => {
          const read = await f.ask(
            f.staff("A", "admin"),
            `select jsonb_path_query_array(public.read_contribution_change_approvals(${q(gift)}, false), '$.history[*].author') as authors`,
          );

          expect(read.code, read.message).toBeNull();

          return readColumn(read.rows[0], "authors");
        };
      }

      it("keeps the name of ordinary staff", async () => {
        const authors = await corrected(await erasureWorld(db));
        await expect(authors()).resolves.toEqual(["Real Ledger"]);
      });

      it.each(PROTECTIONS)(
        "shows the alias of a $level person",
        async ({ shown, ...protection }) => {
          const f = await erasureWorld(db);
          const authors = await corrected(f);
          const { tenant, staff } = f.ids.A;
          await protectedPerson(db, tenant, staff.finance.user, protection);
          await expect(authors()).resolves.toEqual([shown]);
        },
      );

      it("shows no name once the organization erased the person", async () => {
        const f = await erasureWorld(db);
        const authors = await corrected(f);
        const { user } = f.ids.A.staff.finance;
        await db.query(
          "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active) values ($1, $2, 'staff', 'finance', true)",
          [user, f.ids.B.tenant],
        );

        const party = await protectedPerson(
          db,
          f.ids.A.tenant,
          user,
          RESTRICTED,
        );

        await erasePerson(db, adminOf(f, "A"), party);

        const { rows } = await db.query(
          "select first_name from public.profiles where user_id = $1",
          [user],
        );

        expect(rows).toEqual([{ first_name: "Real" }]);
        await expect(authors()).resolves.toEqual(["Name withheld"]);
      });
    });

    describe("Support staff", () => {
      const shown = async (f: StaffNames, user: string) => {
        const { tenant } = f.ids.A;

        const [row] = await inCommand(
          db,
          tenant,
          `select private.support_person_name(${q(tenant)}, ${q(user)}) as alone,
                  (select jsonb_build_object('name', s.name, 'email', s.email)
                     from private.support_staff(${q(tenant)}, ${q(user)}) as s) as listed`,
        );

        return readRow(row);
      };

      async function named(f: StaffNames) {
        const { user } = f.ids.A.staff.development;
        await role(db, null);
        await db.query(
          "update public.profiles set display_name = 'Real Supporter' where user_id = $1",
          [user],
        );

        const before = await shown(f, user);
        expect(before).toEqual({
          alone: "Real Supporter",
          listed: { name: "Real Supporter", email: readText(emailOf(before)) },
        });

        return user;
      }

      const emailOf = ({ listed }: { listed?: unknown }) =>
        readRow(listed).email;

      it.each([...PROTECTIONS, ...UNPUBLISHED])(
        "are $shown, with no address, for a $level person who is no field worker (alias $alias, unpublished $unpublished)",
        async ({ shown: name, ...protection }) => {
          const f = await erasureWorld(db);
          const user = await named(f);
          await protectedPerson(db, f.ids.A.tenant, user, protection);
          await expect(shown(f, user)).resolves.toEqual({
            alone: name,
            listed: { name, email: null },
          });
        },
      );

      it("keep name and address on an ordinary record", async () => {
        const f = await erasureWorld(db);
        const user = await named(f);
        const before = await shown(f, user);
        await protectedPerson(db, f.ids.A.tenant, user, {
          level: "sensitive",
          alias: "Birch",
          unpublished: false,
        });
        await expect(shown(f, user)).resolves.toEqual(before);
      });

      it("are withheld when a record merged into theirs must not be published", async () => {
        const f = await erasureWorld(db);
        const user = await named(f);
        const ordinary = { level: "standard", alias: null } as const;

        const party = await protectedPerson(db, f.ids.A.tenant, user, {
          ...ordinary,
          unpublished: false,
        });

        const other = await protectedPerson(
          db,
          f.ids.A.tenant,
          f.ids.A.staff.hr.user,
          { ...ordinary, unpublished: true },
        );

        await db.query(
          "update public.parties set merged_into_party_id = $2 where id = $1",
          [other, party],
        );
        await expect(shown(f, user)).resolves.toEqual({
          alone: "Name withheld",
          listed: { name: "Name withheld", email: null },
        });
      });

      it("stay withheld after an erasure, when the login works here again", async () => {
        const f = await erasureWorld(db);
        const user = await named(f);
        await withholdLogin(db, f.ids.A.tenant, user);
        await expect(shown(f, user)).resolves.toEqual({
          alone: "Name withheld",
          listed: { name: "Name withheld", email: null },
        });
      });
    });

    describe("who signs a Support reply", () => {
      async function agent(f: StaffNames) {
        const { tenant, staff } = f.ids.A;
        const { user } = staff.development;
        await leavesRecords(db, f, "A", user);
        const before = await supportReply(db, tenant, user);
        expect(before).toEqual({
          name: AGENT_NAME,
          email: `agent-${user}@example.test`,
          avatar_url: "https://photos.example.test/agent.png",
          mark: null,
        });

        return { tenant, user, before };
      }

      const marked: unknown = expect.stringMatching(/^worker_[0-9a-f]{64}$/);

      it.each(UNPUBLISHED)(
        "is the alias or no name, without address or picture, for an agent at level $level who must not be published (alias $alias)",
        async ({ level, alias, unpublished }) => {
          const { tenant, user } = await agent(await erasureWorld(db));
          await protectedPerson(db, tenant, user, {
            level,
            alias,
            unpublished,
          });
          await expect(supportReply(db, tenant, user)).resolves.toEqual({
            name: alias,
            email: null,
            avatar_url: null,
            mark: marked,
          });
        },
      );

      it("stays as it was for an agent who may be published", async () => {
        const { tenant, user, before } = await agent(await erasureWorld(db));
        await protectedPerson(db, tenant, user, {
          level: "standard",
          alias: "Birch",
          unpublished: false,
        });
        await expect(supportReply(db, tenant, user)).resolves.toEqual(before);
      });

      it.each(LEVELS)(
        "stays as it was before this migration for a %s field worker, published or not",
        async (level) => {
          const f = await erasureWorld(db);
          const { tenant, workers } = f.ids.A;
          const { user, party } = workers[level];
          await leavesRecords(db, f, "A", user);

          const both = async () => {
            const answers = [];

            for (const hidden of [false, true]) {
              await db.query(
                "update public.parties set do_not_publish = $2 where id = $1",
                [party, hidden],
              );
              answers.push(await supportReply(db, tenant, user));
            }

            return answers;
          };

          const now = await both();
          expect(now[1]).toMatchObject({
            email: null,
            avatar_url: null,
            mark: marked,
          });
          await runRemainingStaffReaders(db, true);
          await expect(both()).resolves.toEqual(now);
        },
      );
    });

    describe("the photo in the Member Care directory", () => {
      const photos = async (f: StaffNames) => {
        const { rows, code, message } = await f.ask(
          f.staff("A", "member_care"),
          `select id, avatar_url from public.member_care_directory_rows(${q(f.ids.A.tenant)}, null, 250)`,
        );

        expect(code, message).toBeNull();

        return Object.fromEntries(
          LEVELS.map((level) => [
            level,
            readRows(rows).find(
              ({ id }) => id === f.ids.A.workers[level].worker,
            )?.avatar_url,
          ]),
        );
      };

      const photoOf = (f: StaffNames, level: Level) =>
        `https://photos.example.test/${f.ids.A.workers[level].user}.png`;

      it("is the login photo of published standard and sensitive workers only", async () => {
        const f = await erasureWorld(db);
        await expect(photos(f)).resolves.toEqual({
          standard: photoOf(f, "standard"),
          sensitive: photoOf(f, "sensitive"),
          restricted: null,
          high_risk: null,
        });
        await db.query(
          "update public.parties set do_not_publish = true where id = $1",
          [f.ids.A.workers.standard.party],
        );
        await expect(photos(f)).resolves.toMatchObject({
          standard: null,
          sensitive: photoOf(f, "sensitive"),
        });
      });

      it("is left out when a record merged into the worker's must not be published", async () => {
        const f = await erasureWorld(db);
        const { tenant, staff, workers } = f.ids.A;

        const other = await protectedPerson(db, tenant, staff.hr.user, {
          level: "standard",
          alias: null,
          unpublished: true,
        });

        await db.query(
          "update public.parties set merged_into_party_id = $2 where id = $1",
          [other, workers.standard.party],
        );
        await expect(photos(f)).resolves.toMatchObject({
          standard: null,
          sensitive: photoOf(f, "sensitive"),
        });
      });

      it("is left out for a login the organization withholds", async () => {
        const f = await erasureWorld(db);
        await withholdLogin(db, f.ids.A.tenant, f.ids.A.workers.standard.user);
        await expect(photos(f)).resolves.toMatchObject({
          standard: null,
          sensitive: photoOf(f, "sensitive"),
        });
      });
    });

    const STATES = [
      { state: "a restricted person", alias: "Birch" },
      { state: "an erased person", alias: undefined },
    ];

    async function enter(
      tenant: string,
      user: string,
      alias: string | undefined,
    ) {
      await (alias === undefined
        ? withholdLogin(db, tenant, user)
        : protectedPerson(db, tenant, user, { ...RESTRICTED, alias }));

      return alias ?? "Name withheld";
    }

    const sorted = (names: unknown[]) =>
      names.map((name) => readText(name)).toSorted();

    const pick = (items: unknown, ...keys: string[]) =>
      (Array.isArray(items) ? items : []).map((item) => {
        const row = readRow(item);

        return keys.length === 1
          ? row[readText(keys[0])]
          : keys.map((key) => row[key]);
      });

    describe("a sealed care case", () => {
      async function careWorld() {
        const id = care.fixture();
        await care.insertFixture(db, id);

        const ok = async (
          who: care.Person,
          fn: string,
          args: readonly unknown[] = [],
        ) => {
          const answer = await care.run(db, id, who, fn, args);
          expect(answer.code, `${fn}: ${answer.message}`).toBeNull();

          return answer.r;
        };

        const sealed = readText(
          readRow(
            await ok("LEAD", "start_sealed_care_case", [
              id.WORKER,
              "After a loss",
            ]),
          ).id,
        );

        await ok("LEAD", "set_sealed_care_participant", [
          sealed,
          id.COUN,
          "counselor",
        ]);

        return { id, ok, sealed, tenant: readText(id.TA) };
      }

      type CareWorld = Awaited<ReturnType<typeof careWorld>>;

      async function writes({ id, ok, sealed, tenant }: CareWorld) {
        const file = randomUUID();
        await db.query(
          "insert into storage.objects (bucket_id, name) values ('private-files', $1)",
          [`${tenant}/${file}`],
        );
        await db.query(
          `insert into private.stored_files (id, tenant_id, kind, bucket, status, file_name, content_type, byte_size, sha256, object_generation, retention_class, created_by)
           select $1, $2, k.kind, k.bucket, 'checked', 'case-file', 'application/pdf', 100, repeat('a', 64),
                  o.id::text || ':' || coalesce(to_jsonb(o) ->> 'version', o.updated_at::text, ''), k.retention_class, $3
             from private.file_kinds as k, storage.objects as o
            where k.kind = 'sealed_care_file' and o.name = $4`,
          [file, tenant, id.COUN, `${tenant}/${file}`],
        );
        await ok("COUN", "add_sealed_care_file", [sealed, file, "Letter.pdf"]);
        await ok("COUN", "add_sealed_care_entry", [
          sealed,
          "A sealed note",
          null,
        ]);
      }

      async function shown({ ok, sealed }: CareWorld) {
        const opened = readRow(
          await ok("LEAD", "sealed_care_case", [sealed, null]),
        );

        const log = readRow(
          await ok("LEAD", "sealed_care_case_log", [sealed, null, null]),
        );

        const files = readRow(
          await ok("LEAD", "sealed_care_case_files", [sealed, null, null]),
        );

        const people = readRow(
          await ok("LEAD", "sealed_care_people", [sealed]),
        );

        const reviews = readRow(await ok("LEAD", "sealed_care_reviews"));
        const receiving = readRow(await ok("LEAD", "sealed_care_receiving"));

        return {
          participants: pick(opened.people, "name"),
          emergency: pick(opened.emergency_people, "name"),
          notes: pick(opened.entries, "author_name"),
          log: sorted([...new Set(pick(log.items, "actor_name"))]),
          placed: sorted(
            [...new Set(pick(log.items, "person_name"))].filter(
              (name) => name !== null,
            ),
          ),
          files: pick(files.items, "added_by_name"),
          canJoin: sorted(pick(people.people, "name")),
          reviews: pick(reviews.reviews, "person_name"),
          receivers: sorted(pick(receiving.people, "name")),
          namedBy: pick(receiving.people, "named_by_name").filter(
            (name) => name !== null,
          ),
        };
      }

      const names = (counselor: string, second: string) => ({
        participants: ["Lee Lead", counselor],
        emergency: [second],
        notes: [counselor],
        log: ["Lee Lead", counselor, second].toSorted(),
        placed: [counselor],
        files: [counselor],
        canJoin: ["Ode Outsider", second].toSorted(),
        reviews: [second],
        receivers: [
          "Lee Lead",
          "Ode Outsider",
          "Wyn Worker",
          counselor,
          second,
        ].toSorted(),
        namedBy: [counselor],
      });

      it.each(STATES)(
        "names $state by the alias or not at all, and everyone else as before",
        async ({ alias }) => {
          const world = await careWorld();
          const { id, ok, tenant } = world;
          await writes(world);
          await ok("COUN", "set_sealed_care_receiver", [id.LEAD, true]);
          await ok("SECOND", "start_sealed_care_emergency", [
            id.WORKER,
            "She called and nobody on the team can be reached.",
          ]);
          const before = await shown(world);
          expect(before).toMatchObject(names("Cam Counselor", "Sol Second"));

          await enter(tenant, readText(id.COUN), alias);
          const name = await enter(tenant, readText(id.SECOND), alias);
          const after = await shown(world);

          expect({
            ...after,
            log: new Set(after.log),
            placed: new Set(after.placed),
          }).toEqual({
            ...names(name, name),
            log: new Set(names(name, name).log),
            placed: new Set(names(name, name).placed),
          });
          expect(JSON.stringify(after)).not.toMatch(/Counselor|Sol Second/);
        },
      );

      it.each([...STATES, { state: "ordinary staff", alias: "nobody" }])(
        "keeps what it may show as the author for $state",
        async (given) => {
          const world = await careWorld();
          const { id, ok, tenant } = world;

          const name =
            given.alias === "nobody"
              ? "Cam Counselor"
              : await enter(tenant, readText(id.COUN), given.alias);

          await writes(world);
          await ok("COUN", "create_care_thread_post", [id.WORKER, "A post"]);
          await ok("COUN", "create_care_private_note", [id.WORKER, "A note"]);
          await ok("COUN", "log_care_activity", [
            id.WORKER,
            "check_in",
            "A call",
          ]);

          const { rows } = await db.query(
            `select 'activity' as kept, author_name_snapshot as name from public.member_care_activities where author_user_id = $1
           union all select 'private note', author_name_snapshot from public.member_care_private_notes where author_user_id = $1
           union all select 'sealed note', author_name_snapshot from private.sealed_care_entries where author_user_id = $1
           union all select 'file', added_by_name_snapshot from private.sealed_care_files where added_by = $1
           order by 1`,
            [id.COUN],
          );

          expect(rows).toEqual(
            ["activity", "activity", "file", "private note", "sealed note"].map(
              (kept) => ({ kept, name }),
            ),
          );
        },
      );
    });

    it.each(STATES)(
      "a conversation that Support handed to Member Care names $state by the alias or not at all",
      async ({ alias }) => {
        const id = handover.fixture();
        await handover.insertFixture(db, id);
        const tenant = readText(id.TA);

        const ok = async (
          who: handover.Person,
          fn: string,
          args: readonly unknown[] = [],
        ) => {
          const answer = await handover.run(db, id, who, fn, args);
          expect(answer.code, `${fn}: ${answer.message}`).toBeNull();

          return readRow(answer.r);
        };

        await ok("CARER", "set_sealed_care_receiver", [id.CARER, true]);
        await ok("CARER", "set_sealed_care_receiver", [id.SECOND, true]);
        const { conversation } = await handover.seedConversation(db, tenant);
        await db.query(
          `update public.support_messages set author = author || '{"email":"ada@org.example.test"}'
            where tenant_id = $1 and author ->> 'id' = 'agent-AGENT'`,
          [tenant],
        );
        await ok("AGENT", "transfer_support_conversation", [conversation]);

        const listed = await ok("CARER", "sealed_care_intakes", [
          false,
          null,
          null,
        ]);

        const [intake] = pick(listed.items, "id");

        const shown = async () => {
          const opened = await ok("CARER", "sealed_care_intake", [
            intake,
            null,
          ]);

          return {
            by: opened.transferred_by_name,
            readers: pick(opened.people, "name"),
            authors: pick(opened.messages, "author_name", "author_email"),
          };
        };

        const agent = ["Ada Agent", "ada@org.example.test"];
        const before = await shown();
        expect(before).toMatchObject({
          by: "Ada Agent",
          readers: ["Cam Carer", "Sol Second"],
        });
        expect(before.authors.slice(1)).toEqual([agent, agent]);

        await enter(tenant, readText(id.SECOND), alias);
        const name = await enter(tenant, readText(id.AGENT), alias);
        await expect(shown()).resolves.toEqual({
          by: name,
          readers: ["Cam Carer", name],
          authors: [before.authors[0], [name, null], [name, null]],
        });
      },
    );

    it.each(STATES)(
      "the list of platform operators names $state by the alias or not at all",
      async ({ alias }) => {
        const f = await erasureWorld(db);
        const { tenant, staff } = f.ids.A;
        const { user } = staff.admin;
        await db.query(
          "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'test', 'test')",
          [user],
        );
        await db.query(
          "update public.profiles set display_name = 'Real Operator' where user_id = $1",
          [user],
        );

        const shown = async () => {
          const said = await f.ask(
            { ...f.staff("A", "admin"), aal: "aal2" },
            `select jsonb_path_query_array(public.tenant_operators(${q(tenant)}), '$[*].display_name') as names`,
          );

          expect(said.code, said.message).toBeNull();

          return readColumn(said.rows[0], "names");
        };

        await expect(shown()).resolves.toEqual(["Real Operator"]);
        const name = await enter(tenant, user, alias);
        await expect(shown()).resolves.toEqual([name]);
      },
    );

    it("only commands may ask for the name to show", async () => {
      const { rows } = await db.query(
        `select r as role from unnest(array['anon','authenticated','service_role','tenant_guard']) as r
          where has_function_privilege(r, 'private.shown_staff_name(uuid,uuid,text)', 'execute')`,
      );

      expect(rows).toEqual([{ role: "tenant_guard" }]);
    });

    it("no function shows a login's profile name without asking whether it is withheld", async () => {
      const { rows } = await db.query(
        `select p.oid::regprocedure::text as name
           from pg_proc as p
          where p.pronamespace::regnamespace::text in ('public', 'private', 'authz', 'tenant_guard', 'platform')
            and p.prosrc ~ 'private\\.profile_display_name\\('
            and p.prosrc !~ '(withheld_logins?|withheld_member_names|shown_staff_name)\\M'
          order by 1`,
      );

      expect(rows).toEqual([]);
    });
  },
);
