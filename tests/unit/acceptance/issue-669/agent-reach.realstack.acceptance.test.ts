import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";
import { BEGIN_AGENT_COMMAND } from "./agent-proof-harness";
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
} as const;

const PLACES = [
  "a function",
  "a trigger of a table it writes",
  "a policy of a table it writes",
  "a default of a table it writes",
  "a view it reads",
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
    };

    const SET_RETURNING = "authz.request_assignment()";

    it("holds for the opening and for every entry that calls it", async () => {
      const entries = await agentEntries(db);
      const { asked, reached, written } = await reachOf(db, entries);

      expect(entries).toContain(BEGIN_AGENT_COMMAND);
      expect(asked).toEqual([]);
      expect(reached).toEqual(
        expect.arrayContaining([
          "tenant_guard.lock_live_agent(uuid,uuid,uuid,bigint,text)",
          "tenant_guard.lock_live_assignment(tenant_guard.command_context,text)",
          "private.share_agent_work(uuid)",
          "private.share_lock_tenant(uuid)",
          "private.fill_audit_agent()",
          "policy tenant_guard_isolation on public.audit_logs",
        ]),
      );
      expect(written).toEqual(["public.audit_logs"]);
    });

    it.each(
      Object.entries(QUESTIONS).flatMap(([question, meaning]) =>
        PLACES.flatMap((place) =>
          question === SET_RETURNING && /policy|default|view/.test(place)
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

    it("does not excuse an entry because the opening may ask", () =>
      inTx(db, async () => {
        await entry("PERFORM tenant_guard.caller_id();");
        await expect(reachOf(db, [ENTRY])).resolves.toMatchObject({
          asked: [{ word: "caller_id", place: ENTRY }],
        });
      }));
  },
);
