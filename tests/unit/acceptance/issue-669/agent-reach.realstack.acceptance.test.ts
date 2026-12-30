import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";
import { agentEntries, reachOf } from "./agent-reach";

const ENTRY = "tenant_guard.al2898_entry(uuid)";

const INNER = "tenant_guard.al2898_inner(uuid)";

const QUESTIONS = {
  "tenant_guard.caller_id()": "a caller",
  "private.caller_profile_id()": "a caller",
  "auth.uid()": "the login",
  "auth.jwt()": "the login",
  "tenant_guard.request_claims()": "the claims",
  "current_setting('request.jwt.claims', true)": "the claims",
  "current_setting('request.headers', true)": "the claims",
  "tenant_guard.request_assignment_id()": "the assignment header",
  "authz.request_assignment()": "the assignment header",
  "authz.current_tenant_id()": "the assignment header",
  "private.staff_session_state(NULL, NULL, NULL, NULL)": "a staff session",
  "private.require_fresh_staff_proof(NULL, NULL)": "a staff session",
  "authz.staff_read()": "a staff session",
  "tenant_guard.begin_human_command(NULL, NULL)": "a person's opening",
  "private.lock_tenant(NULL)": "a queue alone",
  "private.hold_agent_work(NULL)": "a queue alone",
  "private.hold_agent_work_for_members(NULL)": "a queue alone",
  "private.hold_agent_work_for_organization(NULL)": "a queue alone",
  "tenant_guard.lock_live_assignment(NULL, NULL)": "a second right",
  "tenant_guard.prove_live_assignment(NULL, NULL, NULL, NULL)":
    "a second right",
  "(SELECT is_tenant_admin FROM authz.memberships LIMIT 1)":
    "whether the owner is an administrator",
} as const;

const PLACES = [
  "a function",
  "a trigger of a table it writes",
  "a policy of a table it writes",
  "a default of a table it writes",
  "a view it reads",
  "a policy of a table it reads",
] as const;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: nothing an agent's entry reaches asks who is signed in",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const define = (
      name: string,
      text: string,
      { returns = "void", settings = "SET search_path = ''" } = {},
    ) =>
      db.query(
        `CREATE FUNCTION ${name} RETURNS ${returns} LANGUAGE plpgsql ${settings} AS $planted$ ${text} $planted$`,
      );

    const entry = (text: string) =>
      define(
        "tenant_guard.al2898_entry(p uuid)",
        `BEGIN PERFORM tenant_guard.begin_agent_command(p, NULL, NULL, 'accounting.view'); ${text} END`,
      );

    const table = () =>
      db.query(
        "CREATE TABLE public.al2898_written (id uuid, note text); ALTER TABLE public.al2898_written ENABLE ROW LEVEL SECURITY",
      );

    const WRITE = "INSERT INTO public.al2898_written (id) VALUES (p);";

    const READ = "PERFORM note FROM public.al2898_written;";

    const plant: Record<
      (typeof PLACES)[number],
      (question: string) => Promise<void>
    > = {
      "a function": async (question) => {
        await define(
          "tenant_guard.al2898_inner(p uuid)",
          `BEGIN PERFORM ${question}; END`,
        );
        await entry("PERFORM tenant_guard.al2898_inner(p);");
      },
      "a trigger of a table it writes": async (question) => {
        await table();
        await define(
          "private.al2898_trigger()",
          `BEGIN PERFORM ${question}; RETURN NEW; END`,
          { returns: "trigger" },
        );
        await db.query(
          "CREATE TRIGGER al2898_asks BEFORE INSERT ON public.al2898_written FOR EACH ROW EXECUTE FUNCTION private.al2898_trigger()",
        );
        await entry(WRITE);
      },
      "a policy of a table it writes": async (question) => {
        await table();
        await db.query(
          `CREATE POLICY al2898_asks ON public.al2898_written TO tenant_guard WITH CHECK ((${question})::text IS NULL)`,
        );
        await entry(WRITE);
      },
      "a default of a table it writes": async (question) => {
        await table();
        await db.query(
          `ALTER TABLE public.al2898_written ALTER COLUMN note SET DEFAULT (${question})::text`,
        );
        await entry(WRITE);
      },
      "a view it reads": async (question) => {
        await db.query(
          `CREATE VIEW public.al2898_seen AS SELECT (${question})::text AS answer`,
        );
        await entry("PERFORM answer FROM public.al2898_seen;");
      },
      "a policy of a table it reads": async (question) => {
        await table();
        await db.query(
          `CREATE POLICY al2898_asks ON public.al2898_written FOR SELECT TO tenant_guard USING ((${question})::text IS NULL)`,
        );
        await entry(READ);
      },
    };

    const SET_RETURNING = "authz.request_assignment()";

    const SUBQUERY = "(SELECT is_tenant_admin FROM authz.memberships LIMIT 1)";

    it.each(
      Object.entries(QUESTIONS).flatMap(([question, meaning]) =>
        PLACES.flatMap((place) =>
          (question === SET_RETURNING && /policy|default|view/.test(place)) ||
          (question === SUBQUERY && place.includes("default"))
            ? []
            : [{ question, meaning, place }],
        ),
      ),
    )("finds $question in $place", ({ question, meaning, place }) =>
      inTx(db, async () => {
        await plant[place](question);
        const entries = await agentEntries(db);
        expect(entries).toContain(ENTRY);
        const { asked } = await reachOf(db, entries);
        expect(asked).toContainEqual(expect.objectContaining({ meaning }));
      }),
    );

    it.each([
      ["everybody's reads", "FOR SELECT TO PUBLIC", READ],
      ["everybody's work", "FOR ALL TO PUBLIC", READ],
      [
        "changes, when the entry locks what it reads",
        "FOR UPDATE TO tenant_guard",
        "PERFORM note FROM public.al2898_written FOR UPDATE;",
      ],
    ])("follows a policy for %s", (_name, scope, text) =>
      inTx(db, async () => {
        await table();
        await db.query(
          `CREATE POLICY al2898_asks ON public.al2898_written ${scope} USING (auth.uid() IS NULL)`,
        );
        await entry(text);
        await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
          asked: [{ word: "auth.uid", path: ENTRY }],
        });
      }),
    );

    it.each([
      ["another role", "FOR SELECT TO authenticated USING"],
      ["new rows", "FOR INSERT TO tenant_guard WITH CHECK"],
    ])(
      "leaves a policy for %s alone when the entry only reads",
      (_name, scope) =>
        inTx(db, async () => {
          await table();
          await db.query(
            `CREATE POLICY al2898_asks ON public.al2898_written ${scope} (auth.uid() IS NULL)`,
          );
          await entry(READ);
          await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
            asked: [],
          });
        }),
    );

    it("finds text that is made at run time, because it cannot be read", () =>
      inTx(db, async () => {
        await entry("EXECUTE 'SELECT ' || p::text;");
        await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
          asked: [{ meaning: "text made at run time", place: ENTRY }],
        });
      }));

    it("follows a name without a schema when the function's search path is open", () =>
      inTx(db, async () => {
        await define(
          "tenant_guard.al2898_inner(p uuid)",
          "BEGIN PERFORM tenant_guard.caller_id(); END",
        );
        await define(
          "tenant_guard.al2898_entry(p uuid)",
          "BEGIN PERFORM tenant_guard.begin_agent_command(p, NULL, NULL, 'a.b'); PERFORM al2898_inner(p); END",
          { settings: "SET search_path = tenant_guard" },
        );
        await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
          asked: [{ word: "caller_id", place: INNER, path: ENTRY }],
        });
      }));

    it("follows a row that is removed with the one it belongs to", () =>
      inTx(db, async () => {
        await db.query(
          "CREATE TABLE public.al2898_parent (id uuid PRIMARY KEY); CREATE TABLE public.al2898_child (id uuid REFERENCES public.al2898_parent ON DELETE CASCADE)",
        );
        await define(
          "private.al2898_trigger()",
          "BEGIN PERFORM auth.uid(); RETURN OLD; END",
          { returns: "trigger" },
        );
        await db.query(
          "CREATE TRIGGER al2898_asks BEFORE DELETE ON public.al2898_child FOR EACH ROW EXECUTE FUNCTION private.al2898_trigger()",
        );
        await entry("DELETE FROM public.al2898_parent WHERE id = p;");
        await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
          asked: [{ word: "auth.uid", place: "private.al2898_trigger()" }],
        });
      }));

    it("follows a view to a function in public, and a function to such a view", () =>
      inTx(db, async () => {
        await define(
          "public.al2898_asks()",
          "BEGIN RETURN tenant_guard.caller_id(); END",
          { returns: "uuid" },
        );
        await db.query(
          "CREATE VIEW private.al2898_inner_view AS SELECT public.al2898_asks() AS answer; CREATE VIEW public.al2898_seen AS SELECT answer FROM private.al2898_inner_view",
        );

        for (const view of [
          "private.al2898_inner_view",
          "public.al2898_seen",
        ]) {
          await db.query("SAVEPOINT planted");
          await entry(`PERFORM answer FROM ${view};`);
          await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
            asked: [{ word: "caller_id", place: "public.al2898_asks()" }],
          });
          await db.query("ROLLBACK TO SAVEPOINT planted");
        }
      }));

    it("follows a function that is written as BEGIN ATOMIC", () =>
      inTx(db, async () => {
        await define(
          "public.al2898_asks()",
          "BEGIN RETURN tenant_guard.caller_id(); END",
          { returns: "uuid" },
        );
        await db.query(
          "CREATE FUNCTION tenant_guard.al2898_inner(p uuid) RETURNS uuid LANGUAGE sql SET search_path = '' BEGIN ATOMIC SELECT public.al2898_asks(); END",
        );
        await entry("PERFORM tenant_guard.al2898_inner(p);");
        await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
          asked: [{ word: "caller_id", place: "public.al2898_asks()" }],
        });
      }));

    it.each([
      [
        "between two block comments",
        "/* one */ PERFORM tenant_guard.caller_id(); /* two */",
      ],
      [
        "after two dashes in a string on the same line",
        "PERFORM 'a--b', tenant_guard.caller_id();",
      ],
    ])("reads a question %s", (_name, text) =>
      inTx(db, async () => {
        await entry(text);
        await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
          asked: [{ word: "caller_id", place: ENTRY }],
        });
      }),
    );

    it("finds an entry whose opening stands after two dashes in a string, and none in a comment", () =>
      inTx(db, async () => {
        await define(
          "tenant_guard.al2898_entry(p uuid)",
          "BEGIN PERFORM 'a--b', tenant_guard.begin_agent_command(p, NULL, NULL, 'accounting.view'); END",
        );
        await define(
          "tenant_guard.al2898_inner(p uuid)",
          "BEGIN NULL; /* tenant_guard.begin_agent_command( */ END",
        );
        const entries = await agentEntries(db);
        expect(entries).toContain(ENTRY);
        expect(entries).not.toContain(INNER);
      }));

    it("lets an entry write a table that has the guard's usual policy", () =>
      inTx(db, async () => {
        await table();
        await db.query(
          "ALTER TABLE public.al2898_written ADD COLUMN tenant_id uuid; CREATE POLICY tenant_guard_isolation ON public.al2898_written FOR ALL TO tenant_guard USING (tenant_id = (SELECT tenant_guard.current_tenant_id())) WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()))",
        );
        await entry(WRITE);
        const { asked, written } = await reachOf(db, [ENTRY]);
        expect(written).toEqual(["public.al2898_written", "public.audit_logs"]);
        expect(asked).toEqual([]);
      }));

    it("does not read the catalog outside a transaction, where its names would lack their schema", async () => {
      await expect(agentEntries(db)).rejects.toThrow("inside a transaction");
      await expect(reachOf(db, [])).rejects.toThrow("inside a transaction");
    });

    it("does not excuse an entry because the opening may ask", () =>
      inTx(db, async () => {
        await entry("PERFORM tenant_guard.caller_id();");
        await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
          asked: [{ word: "caller_id", place: ENTRY }],
        });
      }));
  },
);
