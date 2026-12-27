import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  DOMAIN,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";
import { migrationSources } from "../issue-2546/source-rules";
import {
  carrierProblems,
  inertIdentifierProblems,
  migrationProblems,
  ownerProblems,
  writeProblems,
} from "./source-rules";

const FILE = `${DOMAIN}fixture.ts`;
const NAME = "20270322510000_al2554_import_source_namespaces.sql";
const sources = repositorySources();
const modules = [...phase30Files(sources).modules];

const problemsOf = (check: (file: string, text: string) => string[]) =>
  modules.flatMap((file) => check(file, sources.get(file) ?? ""));

describe("#2554 binding carrier", () => {
  it("is named by no Phase 30 module or migration", () => {
    expect(modules).toContain(`${DOMAIN}source-bindings.ts`);
    expect(problemsOf(carrierProblems)).toEqual([]);
    expect(migrationProblems(migrationSources())).toEqual([]);
  });

  it.each([
    'client.from("crm_record_links");',
    'const table = "public.crm_merge_candidates";',
    'type Link = Tables<"crm_record_links">;',
    "row.twenty_object_name;",
    "row.twentyRecordId;",
    'const index = "idx_crm_record_links_unique_twenty_record";',
    'import { sync } from "../../crm/twenty/client";',
    'import { sync } from "@asym/twenty";',
  ])("would be found in %s", (text) => {
    expect(carrierProblems(FILE, text)).toHaveLength(1);
  });

  it.each(['const words = "twenty-four hours";', "const twenty = 20;"])(
    "is not seen in %s",
    (text) => {
      expect(carrierProblems(FILE, text)).toEqual([]);
    },
  );

  it("has no real adapter: only a type and the empty default name the owners' ports", () => {
    expect(
      [...sources].flatMap(([file, text]) =>
        text.includes("OwnerPorts") ? [file] : [],
      ),
    ).toEqual([
      `${DOMAIN}source-binding-ports.ts`,
      `${DOMAIN}source-bindings.ts`,
    ]);
    expect(sources.get(`${DOMAIN}source-bindings.ts`)).toContain(
      "export const LIVE_OWNERS: OwnerPorts | undefined = undefined;",
    );
  });
});

describe("#2554 live owners", () => {
  it("are the only owners a production module passes on", () => {
    expect(
      [...sources].flatMap(([file, text]) =>
        file === `${DOMAIN}source-bindings.ts` ? [] : ownerProblems(file, text),
      ),
    ).toEqual([]);
  });

  it.each([
    "lookUpSource({ namespaces, owners: mine }, context, request);",
    "lookUpMoneyReference({ namespaces, owners }, context, request);",
    "recordSourceBinding(ports, context, request);",
    "readProvenance({ owners: LIVE_OWNERS, ...mine }, context, request);",
    "bindings.readProvenance({ owners: mine }, context, request);",
    'import { lookUpSource as find } from "./source-bindings"; find(ports);',
    "run(recordSourceBinding);",
    'export { readProvenance as read } from "./source-bindings";',
  ])("would be missed in %s", (text) => {
    expect(ownerProblems(FILE, text)).toHaveLength(1);
  });

  it("are fine in a call that names them", () => {
    expect(
      ownerProblems(
        FILE,
        'import { lookUpSource } from "./source-bindings"; lookUpSource({ namespaces, owners: LIVE_OWNERS }, context, request);',
      ),
    ).toEqual([]);
  });
});

describe("#2554 direct writes", () => {
  it("happen in no Phase 30 module", () => {
    expect(problemsOf(writeProblems)).toEqual([]);
  });

  it.each([
    'client.from("donors").insert({});',
    "context.db.from(table).update({});",
    'client["from"]("donors").insert({});',
    'const { from } = client; from("donors").insert({});',
    'const { from: table } = client; table("donors").insert({});',
    'const sql = "insert into public.donors (id) values ($1)";',
    'const sql = "UPDATE public.donors SET name = $1";',
    "const sql = `delete from public.donors`;",
  ])("would be found in %s", (text) => {
    expect(writeProblems(FILE, text)).toHaveLength(1);
  });

  it("lets plain code be", () => {
    expect(
      writeProblems(
        FILE,
        "Array.from(rows); hash.update(bytes); const { from, to } = range; show(from);",
      ),
    ).toEqual([]);
  });

  it.each([
    ["INSERT INTO public.donors (id) VALUES (p_id);", 1],
    ["update private.import_bindings set touched_at = now();", 1],
    ["DELETE FROM public.crm_record_links;", 2],
    ["INSERT INTO public.imports_migration_runs (id) VALUES (p_id);", 0],
    ["SELECT id FROM public.donors FOR UPDATE;", 0],
    ["INSERT INTO public.workflow_dispatch_requests (id) VALUES (p_id);", 0],
    ["UPDATE public.workflow_dispatch_requests SET status = 'pending';", 1],
    [
      "INSERT INTO public.workflow_dispatch_requests (id) VALUES (p_id)\nON CONFLICT (id) DO UPDATE SET status = 'pending';",
      1,
    ],
    [
      "INSERT INTO public.workflow_dispatch_requests (id) VALUES (p_id)\nON CONFLICT (id) DO NOTHING;",
      0,
    ],
    ["DELETE FROM public.workflow_dispatch_requests;", 1],
  ])("judges a migration that holds %s", (sql, count) => {
    const text = `-- imports_migration_\n${sql}`;

    expect(migrationProblems(new Map([["x.sql", text]]))).toHaveLength(count);
  });

  const purge = (body: string, name = "tenant_guard.purge") =>
    `CREATE OR REPLACE FUNCTION ${name}(p_id uuid)\nRETURNS void\nLANGUAGE plpgsql\nAS $$\nBEGIN\n${body}\nEND;\n$$;`;

  const write = "DELETE FROM private.import_rows WHERE id = p_id;";
  const guard = "IF p_id IS NULL THEN RETURN; END IF;";

  it.each([
    ["the same write behind a new check", purge(`${guard}\n  ${write}`), 0],
    [
      "a wider write",
      purge("DELETE FROM private.import_rows WHERE id <> p_id;"),
      1,
    ],
    [
      "one more write",
      purge(`${write}\nDELETE FROM private.import_batches;`),
      1,
    ],
    ["the write in another function", purge(write, "tenant_guard.other"), 1],
    ["the write outside the function", `${purge(guard)}\n${write}`, 1],
  ])("judges a function that is created again with %s", (_, sql, count) => {
    const migrations = new Map([
      ["1.sql", purge(write)],
      ["2.sql", `-- imports_migration_\n${sql}`],
    ]);

    expect(migrationProblems(migrations)).toHaveLength(count);
  });

  it("compares with the last definition before, not with an older or a later one", () => {
    const again = `-- imports_migration_\n${purge(write)}`;

    expect(
      migrationProblems(
        new Map([
          ["1.sql", purge(write)],
          ["2.sql", purge(guard)],
          ["3.sql", again],
          ["4.sql", purge(write)],
        ]),
      ),
    ).toEqual(["3.sql: writes private.import_rows"]);
  });
});

describe("#2554 Phase 30 migrations", () => {
  it.each(["-- Phase 30", "-- P30-F09", "-- imports_migration_"])(
    "are judged when they say %s",
    (words) => {
      const sql = `${words}\nUPDATE public.donors SET name = '';`;

      expect(migrationProblems(new Map([["x.sql", sql]]))).toEqual([
        "x.sql: writes public.donors",
      ]);
    },
  );
});

describe("#2554 source IDs stay inert", () => {
  it("reach no command that charges, refunds, updates or contacts", () => {
    expect(problemsOf(inertIdentifierProblems)).toEqual([]);
  });

  it.each([
    "stripe.charges.create(binding.sourceId);",
    "await refundGift({ id: binding.sourceId });",
    'client.rpc("update_donor", { p_id: binding.sourceId });',
    "const { sourceId: id } = binding; sendEmail(id);",
    "const id = binding.sourceId; const copy = id; updateDonor(copy);",
    "const args = { reference: row.source_object_id }; contactDonor(args);",
    "chargeCard(row.externalId);",
    'import { chargeCard as run } from "../payments"; run(binding.sourceId);',
    "client.rpc(name, { p_id: binding.sourceId });",
    'let id = ""; id = binding.sourceId; chargeCard(id);',
    "const args = {}; args.reference = binding.sourceId; contactDonor(args);",
    "const box = { id: binding.sourceId }; const { id } = box; chargeCard(id);",
    "let id; ({ sourceId: id } = binding); chargeCard(id);",
    'const { "sourceId": id } = binding; chargeCard(id);',
  ])("would be found in %s", (text) => {
    expect(inertIdentifierProblems(FILE, text)).toHaveLength(1);
  });

  it.each([
    "lookUp({ sourceId });",
    "sendEmail(person.id);",
    "client.rpc(name, { p_id: person.id });",
    'import { find as run } from "./find"; run(binding.sourceId);',
    'client.rpc("read_source", { p_source_id: sourceId });',
  ])("are fine in %s", (text) => {
    expect(inertIdentifierProblems(FILE, text)).toEqual([]);
  });
});

describe("#2554 migration and CI", () => {
  const sql = readFileSync(`supabase/migrations/${NAME}`, "utf-8");

  it("names its rollback, which drops the table", () => {
    expect(sql).toContain(`Down: rollback_${NAME}`);
    expect(
      readFileSync(`supabase/migrations/rollback_${NAME}`, "utf-8"),
    ).toContain("DROP TABLE public.imports_migration_source_namespaces;");
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2554/source-namespaces.realstack.acceptance.test.ts",
    ]);
  });
});
