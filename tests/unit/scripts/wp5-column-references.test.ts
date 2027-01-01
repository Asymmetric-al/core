import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  countProjectionLookups,
  dynamicSqlSites,
  evaluate,
  isScanned,
  LEGACY_COLUMNS,
  RELEASE_12_RETIREMENT_LIST,
  scanRepository,
  scanText,
  triggerRowFindings,
} from "../../../scripts/verify/wp5-column-references.mjs";

const evaluated = z.object({
  stale: z.array(z.looseObject({ path: z.string() })),
  unallowed: z.array(
    z.looseObject({
      kind: z.string(),
      table: z.string(),
      line: z.number().optional(),
    }),
  ),
});

const kinds = (path: string, text: string) =>
  scanText(path, text).map((finding: { kind: string }) => finding.kind);

describe("wp5-column-references (AL-2678 WP5-Expand)", () => {
  it("finds a Supabase chain that selects or filters a retired column", () => {
    expect(
      kinds(
        "packages/api/src/a.ts",
        `await client.from("donors").select("id, profile_id").eq("tenant_id", t);`,
      ),
    ).toEqual(["chain"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        `await client.from("profiles").upsert({ id, role: "staff" });`,
      ),
    ).toEqual(["chain"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        `const own = () => admin.from("donors").select("id");\nawait own().in("profile_id", ids);`,
      ),
    ).toEqual(["chain"]);
  });

  it.each([
    [
      "a select list held in a constant",
      `const COLUMNS = "id, role";\nawait client.from("profiles").select(COLUMNS);`,
      ["select:role"],
    ],
    [
      "a typed or asserted constant",
      `const COLUMNS: string = "id, profile_id" as const;\nawait client.from("donors").select(COLUMNS);`,
      ["select:profile_id"],
    ],
    [
      "a constant inside a template",
      `const COLUMNS = \`id, profile_id\`;\nawait client.from("missionaries").select(\`\${COLUMNS}, bio\`);`,
      ["select:profile_id"],
    ],
    [
      "a constant built from another constant",
      `const BASE = "id, role";\nconst COLUMNS = \`\${BASE}, phone\`;\nawait client.from("profiles").select(COLUMNS);`,
      ["select:role"],
    ],
    [
      "a filter column held in a constant",
      `const COLUMN = "tenant_id";\nawait client.from("profiles").select("id").eq(COLUMN, t);`,
      ["eq:tenant_id"],
    ],
    [
      "a written row held in a constant",
      `const row = { id, tenant_id: t };\nawait client.from("profiles").upsert(row);`,
      ["upsert:tenant_id"],
    ],
    [
      "a shorthand key of a written row",
      `await client.from("profiles").update({ phone, role });`,
      ["update:role"],
    ],
    [
      "a constant alias of another constant",
      `const BASE = "id, role";\nconst COLUMNS = BASE;\nawait client.from("profiles").select(COLUMNS);`,
      ["select:role"],
    ],
    [
      "a later declarator in a multi-binding const statement",
      `const OTHER = "id", COLUMNS = "role";\nawait client.from("profiles").select(COLUMNS);`,
      ["select:role"],
    ],
    [
      "a shorthand key in a later row of an array write",
      `await client.from("profiles").upsert([{ phone }, { role }]);`,
      ["upsert:role"],
    ],
    [
      "a shorthand key in a cast row",
      `await client.from("profiles").update({ phone, role } as never);`,
      ["update:role"],
    ],
    [
      "a shorthand key in a satisfies row",
      `await client.from("profiles").insert({ role } satisfies Insert);`,
      ["insert:role"],
    ],
    [
      "a shorthand key in a cast array write",
      `await client.from("profiles").insert([{ role }] as Insert[]);`,
      ["insert:role"],
    ],
    [
      "a shorthand key in a cast element inside an array write",
      `await client.from("profiles").insert([{ phone }, { role } as Insert]);`,
      ["insert:role"],
    ],
    [
      "a shorthand key in a cast constant row",
      `const row = { role } as Update;\nawait client.from("profiles").update(row);`,
      ["update:role"],
    ],
  ])("finds a retired column through %s", (_form, text, uses) => {
    expect(scanText("packages/api/src/a.ts", text)).toMatchObject([
      { kind: "chain", uses },
    ]);
  });

  it("leaves a constant alone when the chain does not pass it, when it embeds another table's column, or when it names a value", () => {
    expect(
      kinds(
        "packages/api/src/a.ts",
        [
          `const OTHER = "id, role";`,
          `const COLUMNS = "id, phone, membership:memberships(role)";`,
          `const role = "staff";`,
          `await client.from("memberships").select(OTHER);`,
          `await client.from("profiles").select(COLUMNS).eq("id", role);`,
          `await client.from("profiles").update({ settings: { a, role, b } });`,
          `const A = B;\nconst B = A;\nawait client.from("profiles").select(A);`,
          `await client.from("profiles").update({ phone: role });`,
          `await client.from("profiles").update(next(role, tenant_id));`,
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("keeps the nested FROM and quoted source aligned after non-BMP characters", () => {
    const query = (table: string) =>
      `WITH m AS (SELECT 1 AS "🚀🚀🚀🚀🚀", d.* FROM (SELECT * FROM public."${table}") d)
SELECT m.profile_id FROM m;`;

    expect(scanText("supabase/seed.sql", query("donors"))).toMatchObject([
      { kind: "sql-column", line: 2, table: "donors" },
    ]);
    expect(scanText("supabase/seed.sql", query("notification_queue"))).toEqual(
      [],
    );
  });

  it("finds the retired foreign-key embeds and SQL writes or aliased reads", () => {
    expect(
      kinds(
        "packages/api/src/a.ts",
        `client.from("missionaries").select("id, profile:profiles!missionaries_profile_id_fkey(email)");`,
      ),
    ).toContain("fk-hint");
    expect(
      kinds(
        "supabase/seed.sql",
        `INSERT INTO public.profiles (id, email, role, tenant_id) VALUES ($1, $2, 'donor', $3);`,
      ),
    ).toEqual(["sql-write"]);
    expect(
      kinds(
        "scripts/cms/seed.mjs",
        "const q = `SELECT m.id FROM public.missionaries m JOIN public.profiles p ON p.id = m.profile_id`;",
      ),
    ).toEqual(["sql-column"]);
  });

  it("finds the column-name form of a retired embed hint by the embed's parent, and leaves another table's profile_id embed alone", () => {
    expect(
      kinds(
        "packages/api/src/a.ts",
        `const S = "id, missionary:missionaries!missionary_id(id, profile:profiles!profile_id(id))";`,
      ),
    ).toEqual(["fk-hint"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        `client.from("donors").select("id, login:profiles!profile_id (email)");`,
      ),
    ).toContain("fk-hint");
    expect(
      kinds(
        "packages/api/src/a.ts",
        `client.from("tenants").select("id, people:profiles!tenant_id(id)");`,
      ),
    ).toEqual(["fk-hint"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        `client.from("profiles").select("id, gifts:donors!profile_id(id)");`,
      ),
    ).toEqual(["fk-hint"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        [
          `client.from("notification_queue").select("id, profile:profiles!profile_id(email)");`,
          `const S = "id, queue:notification_queue!queue_id(id, profile:profiles!profile_id(id))";`,
          `client.from("donors").select("id, tenant:tenants!tenant_id(name)");`,
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("finds a trigger function's NEW or OLD read of a retired column on the table the catalog gives, and not another table's live column of that name", () => {
    const fn = [
      "CREATE FUNCTION private.f() RETURNS trigger LANGUAGE plpgsql AS $$",
      "BEGIN",
      "  -- NEW.role",
      "  IF NEW.profile_id IS DISTINCT FROM OLD.profile_id",
      "     OR NEW.tenant_id <> OLD.tenant_id THEN RETURN NEW; END IF;",
      "  RETURN NEW;",
      "END $$;",
    ].join("\n");

    const rows = (table: string) =>
      triggerRowFindings(fn, table).map(
        (finding: { kind: string; line: number }) =>
          `${finding.kind}@${finding.line}`,
      );

    expect(rows("missionaries")).toEqual(["trigger-row@4", "trigger-row@4"]);
    expect(rows("donors")).toEqual(["trigger-row@4", "trigger-row@4"]);
    expect(rows("profiles")).toEqual(["trigger-row@5", "trigger-row@5"]);
    expect(rows("parties")).toEqual([]);
  });

  it("finds a trigger function's quoted or parenthesised NEW or OLD read of a retired column (review of T-A4, probe 4)", () => {
    const fn = [
      'CREATE FUNCTION private.review_delete() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM OLD."profile_id"; RETURN OLD; END$$;',
      "CREATE FUNCTION private.g() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM (NEW).role; RETURN NEW; END$$;",
    ].join("\n");

    const rows = (table: string) =>
      triggerRowFindings(fn, table).map(
        (finding: { line: number }) => finding.line,
      );

    expect(rows("donors")).toEqual([1]);
    expect(rows("profiles")).toEqual([2]);
    expect(rows("parties")).toEqual([]);
  });

  it("finds an unqualified retired column in a statement that names only the retired tables, and leaves parameters, aliases and strings alone", () => {
    expect(
      kinds(
        "supabase/a.sql",
        "SELECT profile_id FROM public.missionaries WHERE id = $1;",
      ),
    ).toEqual(["sql-column"]);
    expect(
      kinds(
        "supabase/a.sql",
        "SELECT id FROM public.profiles WHERE role = 'staff';",
      ),
    ).toEqual(["sql-column"]);
    expect(
      kinds(
        "supabase/a.sql",
        "SELECT p.id FROM public.profiles AS p WHERE tenant_id = $1;",
      ),
    ).toEqual(["sql-column"]);
    expect(
      kinds(
        "supabase/a.sql",
        [
          "SELECT id FROM public.donors WHERE tenant_id = $1 AND party_id = p_profile_id;",
          "SELECT 'x' AS role FROM public.profiles WHERE display_name = 'role';",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  describe("resolves a bare retired column in a multi-table statement against the catalog's column sets", () => {
    const catalog = {
      donors: ["id", "tenant_id", "party_id", "profile_id", "email"],
      missionaries: ["id", "tenant_id", "party_id", "profile_id"],
      profiles: ["id", "email", "role", "tenant_id"],
      parties: ["id", "tenant_id", "display_name"],
      account_links: ["tenant_id", "user_id", "party_id"],
      notification_queue: ["id", "tenant_id", "profile_id"],
      eve_ai_settings_grants: ["id", "tenant_id", "party_id", "profile_id"],
    };

    const found = (
      text: string,
      columns: Record<string, string[]> | null = catalog,
    ) =>
      scanText("function.sql", text, { columns }).map(
        (finding: { kind: string; line: number; table: string }) =>
          `${finding.kind}@${finding.line} ${finding.table}`,
      );

    const fn = (body: string[], header = "private.f(p_user_id uuid)") =>
      [
        `CREATE OR REPLACE FUNCTION ${header}`,
        " RETURNS uuid",
        " LANGUAGE plpgsql",
        " STABLE SECURITY DEFINER",
        " SET search_path TO ''",
        "AS $function$",
        ...body,
        "$function$",
      ].join("\n");

    it("reports probe s10's exact statement, and probe A4-P8's, inside a plpgsql body, with or without a catalog", () => {
      const s10 = fn([
        "BEGIN",
        "  PERFORM 1 FROM public.donors d JOIN public.parties pt ON pt.id = d.party_id WHERE profile_id = p_user_id;",
        "  RETURN NULL;",
        "END",
      ]);

      expect(found(s10)).toEqual(["sql-column@8 donors"]);
      expect(found(s10, null)).toEqual(["sql-column@8 donors"]);

      const p8 = fn([
        "DECLARE",
        "  v_party_id UUID;",
        "BEGIN",
        "  SELECT al.party_id",
        "    INTO v_party_id",
        "    FROM public.account_links AS al",
        "   WHERE al.tenant_id = p_tenant_id",
        "     AND al.user_id = p_user_id; PERFORM 1 FROM public.donors AS d JOIN public.parties AS pt ON pt.id = d.party_id WHERE profile_id = p_user_id;",
        "  RETURN v_party_id;",
        "END",
      ]);

      expect(found(p8)).toEqual(["sql-column@14 donors"]);
      expect(found(p8, null)).toEqual(["sql-column@14 donors"]);
    });

    it("reports a bare retired column that only a retired table in its query level carries, from a correlated subquery, and when another table there also carries it", () => {
      expect(
        found(
          "SELECT pt.id FROM public.missionaries m JOIN public.parties pt ON pt.id = m.party_id WHERE profile_id = $1;",
        ),
      ).toEqual(["sql-column@1 missionaries"]);
      expect(
        found(
          "SELECT d.id FROM public.donors d WHERE EXISTS (SELECT 1 FROM public.parties pt WHERE pt.id = d.party_id AND profile_id = $1);",
        ),
      ).toEqual(["sql-column@1 donors"]);
      expect(
        found(
          "SELECT m.id FROM public.missionaries m JOIN public.notification_queue q ON q.id = m.id WHERE profile_id = $1;",
        ),
      ).toEqual(["sql-column@1 missionaries"]);
      expect(
        found(
          "SELECT p.id FROM public.profiles p JOIN public.parties pt ON pt.id = p.id WHERE role = 'staff';",
        ),
      ).toEqual(["sql-column@1 profiles"]);
      expect(
        found(
          "SELECT p.id FROM public.profiles p JOIN public.parties pt ON pt.id = p.id WHERE tenant_id = $1;",
        ),
      ).toEqual(["sql-column@1 profiles"]);
    });

    it("reports the frozen case's comma join of donors with eve_ai_settings_grants, where both carry profile_id and the bare name stays ambiguous (D-18)", () => {
      expect(
        found(
          "SELECT d.id FROM public.donors d, public.eve_ai_settings_grants g WHERE profile_id = $1;",
        ),
      ).toEqual(["sql-column@1 donors"]);
    });

    it("reports a retired column in an ON CONFLICT target of an insert into its table, with or without a catalog, and leaves the same target on a table that keeps the column alone (thread 4879256088)", () => {
      const donors =
        "INSERT INTO public.donors (id, tenant_id, name) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, profile_id) DO NOTHING;";

      expect(found(donors)).toEqual(["sql-column@1 donors"]);
      expect(found(donors, null)).toEqual(["sql-column@1 donors"]);
      expect(
        found(
          "INSERT INTO public.notification_queue (id, tenant_id) VALUES ($1, $2) ON CONFLICT (tenant_id, profile_id) DO NOTHING;",
        ),
      ).toEqual([]);
    });

    const guarded = (statement: string) =>
      fn(
        [
          "BEGIN",
          "  IF p_id IS NOT NULL THEN",
          `    ${statement}`,
          "  END IF;",
          "  RETURN NULL;",
          "END",
        ],
        "private.f(p_id uuid)",
      );

    it("reports UPDATE ONLY public.donors SET profile_id = NULL as plain SQL and inside a plpgsql body behind IF p_id IS NOT NULL, with or without a catalog (thread 4880663726)", () => {
      const statement =
        "UPDATE ONLY public.donors SET profile_id = NULL WHERE id = p_id;";

      expect(found(statement)).toEqual(["sql-write@1 donors"]);
      expect(found(statement, null)).toEqual(["sql-write@1 donors"]);
      expect(found(guarded(statement))).toEqual(["sql-write@9 donors"]);
      expect(found(guarded(statement), null)).toEqual(["sql-write@9 donors"]);
    });

    it.each([
      [
        "UPDATE ONLY t",
        "UPDATE ONLY public.donors SET profile_id = NULL WHERE id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE t *",
        "UPDATE public.donors * SET profile_id = NULL WHERE id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE ONLY t *, which Postgres 17 rejects at the *",
        "UPDATE ONLY public.donors * SET profile_id = NULL WHERE id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE ONLY (t)",
        "UPDATE ONLY (public.donors) SET profile_id = NULL WHERE id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE ONLY ( s . t ) AS d",
        "UPDATE ONLY ( public . donors ) AS d SET profile_id = NULL WHERE d.id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE t * AS d",
        "UPDATE public.donors * AS d SET profile_id = NULL WHERE d.id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE t AS d",
        "UPDATE public.donors AS d SET profile_id = NULL WHERE d.id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE t d",
        "UPDATE public.donors d SET profile_id = NULL WHERE d.id = p_id;",
        "sql-write",
      ],
      [
        'UPDATE "public"."donors"',
        'UPDATE "public"."donors" SET profile_id = NULL WHERE id = p_id;',
        "sql-write",
      ],
      [
        'UPDATE public."donors" SET "profile_id"',
        'UPDATE public."donors" SET "profile_id" = NULL WHERE id = p_id;',
        "sql-write",
      ],
      [
        "UPDATE in mixed case",
        "UPDATE Public.Donors SET Profile_Id = NULL WHERE Id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE with a newline after the keyword and the table",
        "UPDATE\n      public.donors\n      SET profile_id = NULL WHERE id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE with a comment before the table",
        "UPDATE /* the donor row */ public.donors SET profile_id = NULL WHERE id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE s . t",
        "UPDATE public . donors SET profile_id = NULL WHERE id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE with a comment inside the dot",
        "UPDATE public/* x */.donors SET profile_id = NULL WHERE id = p_id;",
        "sql-write",
      ],
      [
        "UPDATE ... SET (a, b) = (...), whose unparsed target list is also reported as a read",
        "UPDATE public.donors SET (profile_id, email) = (NULL, NULL) WHERE id = p_id;",
        "sql-write and sql-column",
      ],
      [
        'INSERT INTO "public"."donors"',
        'INSERT INTO "public"."donors" (id, profile_id) VALUES (p_id, NULL);',
        "sql-write",
      ],
      [
        "INSERT INTO t AS d",
        "INSERT INTO public.donors AS d (id, profile_id) VALUES (p_id, NULL);",
        "sql-write",
      ],
      [
        "INSERT in mixed case",
        "INSERT INTO Public.Donors (Id, Profile_Id) VALUES (p_id, NULL);",
        "sql-write",
      ],
      [
        "INSERT with a comment and a newline before the table",
        "INSERT INTO -- the donor row\n      public.donors (id, profile_id) VALUES (p_id, NULL);",
        "sql-write",
      ],
      [
        "INSERT INTO s . t",
        "INSERT INTO public . donors (id, profile_id) VALUES (p_id, NULL);",
        "sql-write",
      ],
      [
        "INSERT ... ON CONFLICT DO UPDATE SET",
        "INSERT INTO public.donors (id, email) VALUES (p_id, NULL) ON CONFLICT (id) DO UPDATE SET profile_id = NULL;",
        "sql-write",
      ],
      [
        "INSERT INTO s . t ... ON CONFLICT (column)",
        "INSERT INTO public . donors (id, email) VALUES (p_id, NULL) ON CONFLICT (profile_id) DO NOTHING;",
        "sql-column",
      ],
      [
        "DELETE FROM ONLY t",
        "DELETE FROM ONLY public.donors WHERE profile_id = p_id;",
        "sql-column",
      ],
      [
        "DELETE FROM t *",
        "DELETE FROM public.donors * WHERE profile_id = p_id;",
        "sql-column",
      ],
      [
        "DELETE FROM ONLY (t) d",
        "DELETE FROM ONLY (public.donors) d WHERE d.profile_id = p_id;",
        "sql-column",
      ],
      [
        "DELETE FROM ONLY t d",
        "DELETE FROM ONLY public.donors d WHERE d.profile_id = p_id;",
        "sql-column",
      ],
      [
        "DELETE FROM ONLY t AS d",
        "DELETE FROM ONLY public.donors AS d WHERE d.profile_id = p_id;",
        "sql-column",
      ],
      [
        "DELETE in mixed case",
        "DELETE FROM Public.Donors WHERE Profile_Id = p_id;",
        "sql-column",
      ],
      [
        "DELETE FROM s . t",
        "DELETE FROM public . donors WHERE profile_id = p_id;",
        "sql-column",
      ],
      [
        "DELETE ... USING ONLY t d",
        "DELETE FROM public.notification_queue q USING ONLY public.donors d WHERE d.profile_id = q.profile_id;",
        "sql-column",
      ],
      [
        "FROM ONLY t d",
        "PERFORM d.profile_id FROM ONLY public.donors d WHERE d.id = p_id;",
        "sql-column",
      ],
      [
        "FROM t * d",
        "PERFORM d.profile_id FROM public.donors * d WHERE d.id = p_id;",
        "sql-column",
      ],
      [
        "FROM ONLY (t) AS d",
        "PERFORM d.profile_id FROM ONLY (public.donors) AS d WHERE d.id = p_id;",
        "sql-column",
      ],
      [
        "FROM ONLY t, unqualified",
        "PERFORM profile_id FROM ONLY public.donors WHERE id = p_id;",
        "sql-column",
      ],
      [
        "FROM s . t d",
        "PERFORM d.profile_id FROM public . donors d WHERE d.id = p_id;",
        "sql-column",
      ],
      [
        "a read in mixed case",
        "PERFORM D.Profile_Id FROM Public.Donors D WHERE D.Id = p_id;",
        "sql-column",
      ],
      [
        'FROM "public"."donors" d',
        'PERFORM d.profile_id FROM "public"."donors" d WHERE d.id = p_id;',
        "sql-column",
      ],
      [
        "FROM with a comment before the table",
        "PERFORM d.profile_id FROM /* the donor row */ public.donors d WHERE d.id = p_id;",
        "sql-column",
      ],
      [
        "JOIN ONLY t d",
        "PERFORM d.profile_id FROM public.notification_queue q JOIN ONLY public.donors d ON d.id = q.id;",
        "sql-column",
      ],
      [
        "MERGE INTO t ... UPDATE SET",
        "MERGE INTO public.donors d USING (SELECT p_id AS id) s ON d.id = s.id WHEN MATCHED THEN UPDATE SET profile_id = NULL;",
        "sql-column",
      ],
      [
        "MERGE INTO ONLY t AS d ... INSERT (columns)",
        "MERGE INTO ONLY public.donors AS d USING (SELECT p_id AS id) s ON d.id = s.id WHEN NOT MATCHED THEN INSERT (id, profile_id) VALUES (s.id, NULL);",
        "sql-column",
      ],
      [
        "MERGE ... USING t d",
        "MERGE INTO public.notification_queue q USING public.donors d ON d.id = q.id WHEN MATCHED THEN UPDATE SET tenant_id = d.profile_id;",
        "sql-column",
      ],
    ])(
      "reports the retired column for the head form %s, as plain SQL and behind IF p_id IS NOT NULL, with or without a catalog (piece 3: nothing is blanked that was not checked)",
      (_form, statement, kind) => {
        const want = (line: number) =>
          kind === "not seen"
            ? []
            : kind.split(" and ").map((each) => `${each}@${line} donors`);

        expect(found(statement)).toEqual(want(1));
        expect(found(statement, null)).toEqual(want(1));
        expect(found(guarded(statement))).toEqual(want(9));
        expect(found(guarded(statement), null)).toEqual(want(9));
      },
    );

    it("still leaves a kept table's update targets, insert list, conflict target and DO UPDATE targets alone in every head form the write check reads, beside a retired table that carries the same column (piece 3)", () => {
      expect(
        found(
          [
            "UPDATE ONLY (public.notification_queue) AS q SET profile_id = d.id FROM public.donors AS d WHERE q.id = d.id;",
            "UPDATE public.notification_queue * q SET profile_id = d.id FROM ONLY public.donors d WHERE q.id = d.id;",
            "UPDATE Public.Notification_Queue q SET Profile_Id = d.id FROM public.donors d WHERE q.id = d.id;",
            'INSERT INTO "public"."notification_queue" AS q (id, profile_id) SELECT d.id, d.id FROM public.donors d;',
            "INSERT INTO public . notification_queue (id, profile_id) SELECT d.id, d.id FROM public.donors d ON CONFLICT (profile_id) DO UPDATE SET profile_id = EXCLUDED.profile_id;",
          ].join("\n"),
        ),
      ).toEqual([]);
    });

    it("reads a parenthesised query an INSERT takes its rows from, which is no column list, a statement's read of a retired column of the table it writes, in a SET value as anywhere else outside the targets (review thread 4883899958), and a name followed by = inside a SET value, which is no SET target (piece 3, item 4)", () => {
      const text = [
        "INSERT INTO public.notification_queue (SELECT d.id, d.tenant_id, profile_id FROM public.donors d);",
        "INSERT INTO public.profiles (id, role) SELECT id, 'staff' FROM public.profiles WHERE role = 'admin';",
        "UPDATE public.donors SET profile_id = NULL WHERE email IN (SELECT email FROM public.donors WHERE profile_id = p_id);",
        "UPDATE public.donors SET email = profile_id WHERE id = p_id;",
        "UPDATE public.donors SET email = (SELECT max(s.email) FROM (SELECT p.email, role = 'admin' AS staff FROM public.profiles p) s WHERE s.staff) WHERE id = p_id;",
      ].join("\n");

      expect(found(text)).toEqual([
        "sql-column@1 donors",
        "sql-write@2 profiles",
        "sql-column@2 profiles",
        "sql-write@3 donors",
        "sql-column@3 donors",
        "sql-write@4 donors",
        "sql-column@4 donors",
        "sql-column@5 profiles",
      ]);
      expect(found(text, null)).toEqual(found(text));
    });

    it("leaves a bare profile_id that belongs only to a table which keeps it, a live tenant_id, and another table's insert list or update target alone", () => {
      expect(
        found(
          [
            "SELECT p.email FROM public.profiles p JOIN public.eve_ai_settings_grants g ON g.party_id = p.id WHERE profile_id = $1;",
            "SELECT d.id FROM public.donors d WHERE d.party_id IN (SELECT g.party_id FROM public.eve_ai_settings_grants g WHERE profile_id = $1);",
            "SELECT d.id FROM public.donors d JOIN public.parties pt ON pt.id = d.party_id WHERE tenant_id = $1;",
            "INSERT INTO public.eve_ai_settings_grants (tenant_id, profile_id) SELECT d.tenant_id, $1 FROM public.donors d WHERE d.id = $2;",
            "UPDATE public.notification_queue AS q SET profile_id = $1 FROM public.donors AS d WHERE q.id = d.id;",
            "SELECT 'profile_id' AS label FROM public.donors d JOIN public.parties pt ON pt.id = d.party_id;",
          ].join("\n"),
        ),
      ).toEqual([]);
    });

    it("reports a read of a retired column through a %ROWTYPE variable, a record selected from a retired table, or a row-typed parameter, and not another field of that row", () => {
      expect(
        found(
          fn([
            "DECLARE",
            "  v_donor public.donors%ROWTYPE;",
            "  v_party public.parties%ROWTYPE;",
            "BEGIN",
            "  SELECT * INTO v_donor FROM public.donors WHERE id = p_user_id;",
            "  SELECT * INTO v_party FROM public.parties WHERE id = v_donor.party_id;",
            "  RETURN v_donor.profile_id;",
            "END",
          ]),
        ),
      ).toEqual(["row-variable@13 donors"]);
      expect(
        found(
          fn([
            "DECLARE",
            "  v_row record;",
            "BEGIN",
            "  SELECT m.* INTO STRICT v_row FROM public.missionaries AS m WHERE m.id = p_user_id;",
            "  IF v_row.profile_id IS NULL THEN RETURN v_row.party_id; END IF;",
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual(["row-variable@11 missionaries"]);
      expect(
        found(
          [
            "CREATE OR REPLACE FUNCTION public.g(p public.profiles)",
            " RETURNS boolean",
            " LANGUAGE sql",
            "AS $function$ SELECT p.role = 'staff' AND p.email IS NOT NULL $function$",
          ].join("\n"),
        ),
      ).toEqual(["row-variable@4 profiles"]);
    });

    it("leaves a record whose field takes a retired column's name from another table's value, and a trigger row's field filled from a retired table, alone", () => {
      expect(
        found(
          fn([
            "DECLARE",
            "  v_worker RECORD;",
            "BEGIN",
            "  SELECT (SELECT link.user_id FROM public.account_links AS link WHERE link.party_id = worker.party_id) AS profile_id, worker.party_id",
            "    INTO v_worker FROM public.missionaries AS worker WHERE worker.id = p_user_id;",
            "  SELECT profile.id INTO NEW.author_user_id FROM public.profiles AS profile WHERE profile.id = p_user_id;",
            "  RETURN v_worker.profile_id;",
            "END",
          ]),
        ),
      ).toEqual([]);
    });

    it("over-reports on purpose a record filled from a retired table and then from a table that keeps the column, since it does no flow analysis, and leaves a second record variable for the second table alone (thread 4879256126)", () => {
      expect(
        found(
          fn([
            "DECLARE",
            "  r RECORD;",
            "BEGIN",
            "  SELECT * INTO r FROM public.donors WHERE id = p_user_id;",
            "  SELECT * INTO r FROM public.notification_queue WHERE id = p_user_id;",
            "  RETURN r.profile_id;",
            "END",
          ]),
        ),
      ).toEqual(["row-variable@12 donors"]);
      expect(
        found(
          fn([
            "DECLARE",
            "  r RECORD;",
            "  q RECORD;",
            "BEGIN",
            "  SELECT * INTO r FROM public.donors WHERE id = p_user_id;",
            "  SELECT * INTO q FROM public.notification_queue WHERE id = p_user_id;",
            "  RETURN q.profile_id;",
            "END",
          ]),
        ),
      ).toEqual([]);
    });

    it("reports a retired column read through EXECUTE, whether the statement is a literal or a format() template, and not a dynamic read of another table", () => {
      expect(
        found(
          fn([
            "DECLARE",
            "  v_found uuid;",
            "BEGIN",
            "  EXECUTE format('SELECT id FROM public.donors WHERE %I = $1', 'profile_id') INTO v_found USING p_user_id;",
            "  EXECUTE 'SELECT tenant_id FROM public.profiles WHERE id = $1' INTO v_found USING p_user_id;",
            "  EXECUTE format('SELECT 1 FROM %I.%I WHERE id = $1', 'public', 'parties') USING p_user_id;",
            "  RETURN v_found;",
            "END",
          ]),
        ),
      ).toEqual(["dynamic-sql@10 donors", "dynamic-sql@11 profiles"]);
    });

    it("reports a retired column that only the joined statement spells: literals concatenated across the name, two literals joined by a line break, a format() argument built from literals and a concat() of literals (thread 4879256136)", () => {
      expect(
        found(
          fn([
            "BEGIN",
            "  EXECUTE 'SELECT 1 FROM public.donors WHERE pro' || 'file_id IS NULL';",
            "  EXECUTE 'SELECT 1 FROM public.donors WHERE pro'",
            "    'file_id IS NULL';",
            "  EXECUTE format('SELECT 1 FROM public.%s WHERE %s IS NULL', 'donors', 'pro' || 'file_id');",
            "  EXECUTE concat('SELECT 1 FROM public.donors WHERE pro', 'file_id IS NULL');",
            "END",
          ]),
        ),
      ).toEqual([
        "dynamic-sql@8 donors",
        "dynamic-sql@9 donors",
        "dynamic-sql@11 donors",
        "dynamic-sql@12 donors",
      ]);
    });

    it("reports a constant EXECUTE whose SQL text holds a semicolon, in a format() template, a dollar-quoted literal or a -- comment inside an E'' literal, and one with a semicolon in a -- comment between its literals, behind a non-NULL branch, and calls each of them constant (piece 3, item 7)", () => {
      const body = fn([
        "BEGIN",
        "  IF p_user_id IS NOT NULL THEN",
        "    EXECUTE format('SELECT 1; SELECT %I FROM %I', 'profile_id', 'donors');",
        "    EXECUTE $q$SELECT 1; SELECT profile_id FROM public.donors$q$;",
        "    EXECUTE E'SELECT profile_id -- the old link; gone\\nFROM public.donors';",
        "    EXECUTE 'SELECT profile_id ' -- the old link; gone",
        "      || 'FROM public.donors';",
        "  END IF;",
        "  RETURN NULL;",
        "END",
      ]);

      expect(found(body)).toEqual([
        "dynamic-sql@9 donors",
        "dynamic-sql@10 donors",
        "sql-column@10 donors",
        "dynamic-sql@11 donors",
        "dynamic-sql@12 donors",
      ]);
      expect(found(body, null)).toEqual(found(body));
      expect(
        dynamicSqlSites(body).map(
          (site: { line: number; constant: boolean }) =>
            `${site.line} ${site.constant ? "constant" : "built"}`,
        ),
      ).toEqual(["9 constant", "10 constant", "11 constant", "12 constant"]);
    });

    it("reads a statement to its own end, not to a semicolon inside a string literal, so a qualified read or an update target after such a semicolon is still reported (piece 3, item 7)", () => {
      const body = fn([
        "BEGIN",
        "  PERFORM d.profile_id, 'a;b' FROM public.donors d WHERE d.id = p_user_id;",
        "  UPDATE public.donors SET email = 'a;b', profile_id = NULL WHERE id = p_user_id;",
        "  RETURN NULL;",
        "END",
      ]);

      expect(found(body)).toEqual([
        "sql-column@8 donors",
        "sql-write@9 donors",
      ]);
      expect(found(body, null)).toEqual(found(body));
    });

    it("does not see a qualified read or a SET target after a semicolon inside a dollar-quoted literal in the middle of a statement other than an EXECUTE, a limit ADR 0011 names (piece 3, item 7, not seen)", () => {
      const body = fn([
        "BEGIN",
        "  PERFORM d.profile_id, $x$a;b$x$ FROM public.donors d WHERE d.id = p_user_id;",
        "  UPDATE public.donors SET email = $x$a;b$x$, profile_id = NULL WHERE id = p_user_id;",
        "  RETURN NULL;",
        "END",
      ]);

      expect(found(body)).toEqual([]);
      expect(found(body, null)).toEqual([]);
    });

    it("reports a retired column however it is spelled: quoted, quoted and qualified, inside a JavaScript query string, or read as a field of a composite row value, and counts an unresolved composite read of profile_id or role against every table that drops it (review of T-A4, probes 1 and 2)", () => {
      expect(
        found(
          fn([
            "BEGIN",
            '  PERFORM d."profile_id" FROM public.donors AS d LIMIT 1;',
            '  PERFORM "profile_id" FROM "public"."missionaries" LIMIT 1;',
            "  PERFORM 1 FROM public.profiles AS p WHERE p.\"role\" = 'staff';",
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual([
        "sql-column@8 donors",
        "sql-column@9 missionaries",
        "sql-column@10 profiles",
      ]);
      expect(
        found(
          fn([
            "BEGIN",
            "  PERFORM (x.donor).profile_id FROM (SELECT d AS donor FROM public.donors AS d LIMIT 1) AS x;",
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual(["composite-field@8 donors"]);
      expect(
        found(
          fn([
            "DECLARE",
            "  v_worker public.missionaries%ROWTYPE;",
            "BEGIN",
            '  RETURN (v_worker)."profile_id";',
            "END",
          ]),
        ),
      ).toEqual(["composite-field@10 missionaries"]);
      expect(
        found(
          fn([
            "BEGIN",
            "  PERFORM (private.worker_row(p_user_id)).profile_id;",
            "  PERFORM (private.worker_row(p_user_id)).tenant_id;",
            "  PERFORM (private.login_row(p_user_id)).role;",
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual([
        "composite-field@8 donors",
        "composite-field@8 missionaries",
        "composite-field@10 profiles",
      ]);
      expect(
        kinds(
          "scripts/cms/seed.mjs",
          'const q = `SELECT d."profile_id" FROM public.donors AS d WHERE d.id = $1`;',
        ),
      ).toEqual(["sql-column"]);
      expect(
        found(
          fn([
            "BEGIN",
            "  PERFORM (x.link).user_id FROM (SELECT l AS link FROM public.account_links AS l) AS x;",
            '  PERFORM "Profile_Id" FROM public.parties LIMIT 1;',
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual([]);
    });
  });

  describe("resolves a name against its own query first (review of T-A4, the shadow CTE)", () => {
    const found = (text: string) =>
      scanText("function.sql", text, {
        columns: {
          donors: ["id", "tenant_id", "party_id", "profile_id"],
          account_links: ["tenant_id", "user_id", "party_id"],
        },
      }).map(
        (finding: { kind: string; line: number; table: string }) =>
          `${finding.kind}@${finding.line} ${finding.table}`,
      );

    const fn = (body: string[]) =>
      [
        "CREATE OR REPLACE FUNCTION private.f(p_user_id uuid)",
        " RETURNS uuid",
        " LANGUAGE plpgsql",
        " STABLE SECURITY DEFINER",
        " SET search_path TO ''",
        "AS $function$",
        ...body,
        "$function$",
      ].join("\n");

    it("leaves a CTE or derived table named like a retired table, or one that projects another table's value as profile_id, alone, and still reports a retired column such a name passes through with * or reads beside it", () => {
      expect(
        found(
          fn([
            "BEGIN",
            "  PERFORM 1 FROM (WITH donors AS (SELECT user_id AS profile_id FROM public.account_links) SELECT d.profile_id FROM donors AS d) AS actual_links;",
            "  PERFORM donors.profile_id FROM (SELECT user_id AS profile_id FROM public.account_links) AS donors;",
            "  PERFORM 1 FROM (WITH donors AS (SELECT user_id AS profile_id FROM public.account_links) SELECT profile_id FROM donors) AS bare;",
            "  PERFORM 1 FROM public.donors AS d WHERE EXISTS (SELECT profile_id FROM (SELECT user_id AS profile_id FROM public.account_links) AS x);",
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual([]);
      expect(
        found(
          fn([
            "BEGIN",
            "  PERFORM 1 FROM (WITH donors AS (SELECT * FROM public.donors) SELECT d.profile_id FROM donors AS d) AS starred;",
            "  PERFORM 1 FROM (WITH x AS (SELECT 1) SELECT d.profile_id FROM public.donors AS d, x) AS qualified;",
            "  PERFORM profile_id FROM (SELECT * FROM public.donors) AS x;",
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual([
        "sql-column@8 donors",
        "sql-column@9 donors",
        "sql-column@10 donors",
      ]);
    });

    it("answers a 16-level SELECT * chain of CTEs ending in SELECT profile_id with at most two lookups per CTE, not a number that doubles at each level, and a CTE that selects * from itself without running out of stack (thread 4879256117)", () => {
      const chain = (levels: number, innermost: string) => {
        const ctes = [`c0 AS (${innermost})`];

        for (let level = 1; level < levels; level += 1) {
          ctes.push(`c${level} AS (SELECT * FROM c${level - 1})`);
        }

        return fn([
          "BEGIN",
          `  PERFORM profile_id FROM (WITH ${ctes.join(", ")} SELECT * FROM c${levels - 1}) AS x;`,
          "  RETURN NULL;",
          "END",
        ]);
      };

      const kept = chain(
        16,
        "SELECT user_id AS profile_id FROM public.account_links",
      );

      expect(countProjectionLookups(() => found(kept))).toBeLessThanOrEqual(
        2 * 17,
      );
      expect(found(kept)).toEqual([]);
      expect(found(chain(16, "SELECT * FROM public.donors"))).toEqual([
        "sql-column@8 donors",
      ]);
      expect(
        found(
          fn([
            "BEGIN",
            "  PERFORM profile_id FROM (WITH RECURSIVE t AS (SELECT * FROM t) SELECT * FROM t) AS x;",
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual([]);
    });

    it("resolves an alias or a CTE name from the level where the reference stands, so a derived table or CTE bound inside a subquery hides nothing outside it (threads 4879256073 and 4879256110)", () => {
      expect(
        found(
          fn([
            "BEGIN",
            "  PERFORM d.profile_id FROM public.donors d WHERE EXISTS (SELECT 1 FROM (SELECT 1 AS profile_id) d);",
            "  PERFORM d.profile_id FROM donors d WHERE EXISTS (WITH donors AS (SELECT 1 AS profile_id) SELECT 1 FROM donors);",
            "  PERFORM profile_id FROM donors WHERE EXISTS (WITH donors AS (SELECT 1 AS profile_id) SELECT 1 FROM donors);",
            "  PERFORM x.profile_id FROM (SELECT * FROM donors) x WHERE EXISTS (WITH donors AS (SELECT 1 AS profile_id) SELECT 1 FROM donors);",
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual([
        "sql-column@8 donors",
        "sql-column@9 donors",
        "sql-column@10 donors",
        "sql-column@11 donors",
      ]);
      expect(
        found(
          fn([
            "BEGIN",
            "  PERFORM d.profile_id FROM (SELECT 1 AS profile_id) d;",
            "  PERFORM 1 FROM public.donors d WHERE EXISTS (SELECT d.profile_id FROM (SELECT 1 AS profile_id) d);",
            "  PERFORM 1 FROM public.parties p WHERE EXISTS (WITH donors AS (SELECT 1 AS profile_id) SELECT donors.profile_id, profile_id FROM donors);",
            "  RETURN NULL;",
            "END",
          ]),
        ),
      ).toEqual([]);
    });
  });

  describe("classifies each EXECUTE as constant or built from values, since only a constant one can be scanned", () => {
    const sites = (body: string[]) =>
      dynamicSqlSites(
        [
          "CREATE OR REPLACE FUNCTION private.f(p_user_id uuid)",
          " RETURNS void",
          " LANGUAGE plpgsql",
          "AS $function$",
          ...body,
          "$function$",
        ].join("\n"),
      ).map(
        (site: { line: number; constant: boolean }) =>
          `${site.line} ${site.constant ? "constant" : "built"}`,
      );

    it("calls a literal, a concatenation of literals and a format() of literals constant, and anything naming a variable, a column or a call on one built (review of T-A4, probe 3)", () => {
      expect(
        sites([
          "DECLARE field_name text := 'profile_id';",
          "BEGIN",
          "  EXECUTE 'SELECT 1 FROM public.parties';",
          "  EXECUTE 'SELECT 1 ' || 'FROM public.parties' INTO v USING p_user_id;",
          "  EXECUTE format('SELECT %I FROM public.donors', 'id') INTO v;",
          "  EXECUTE 'SELECT ' || quote_ident(field_name) || ' FROM public.donors LIMIT 1';",
          "  EXECUTE format('SELECT %I FROM public.donors', field_name);",
          "  EXECUTE v_sql;",
          "  RETURN QUERY EXECUTE format('SELECT %s', p_user_id);",
          "  FOR r IN EXECUTE 'SELECT 1' LOOP END LOOP;",
          "END",
        ]),
      ).toEqual([
        "7 constant",
        "8 constant",
        "9 constant",
        "10 built",
        "11 built",
        "12 built",
        "13 built",
        "14 constant",
      ]);
      expect(
        dynamicSqlSites(
          "CREATE TRIGGER t BEFORE DELETE ON public.donors FOR EACH ROW EXECUTE FUNCTION private.f();",
        ),
      ).toEqual([]);
    });

    it("classifies EXECUTE by statement context even when the operand resembles trigger syntax", () => {
      for (const name of ["procedure", "function"]) {
        const command = `DECLARE ${name} text := 'SELECT pro' || 'file_id FROM donors'; BEGIN EXECUTE ${name} USING p; END;`;
        expect(dynamicSqlSites(command)).toEqual([
          { constant: false, line: 1 },
        ]);
        expect(dynamicSqlSites(`EXECUTE ${name};`)).toEqual([
          { constant: false, line: 1 },
        ]);
        expect(
          dynamicSqlSites(
            `CREATE TRIGGER t BEFORE DELETE ON public.donors FOR EACH ROW EXECUTE /* call */ ${name} private.f();`,
          ),
        ).toEqual([]);
      }

      expect(
        dynamicSqlSites(
          "GRANT EXECUTE ON FUNCTION private.f() TO app; REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM app;",
        ),
      ).toEqual([]);
      expect(dynamicSqlSites("EXECUTE 'EXECUTE procedure';")).toEqual([
        { constant: false, line: 1 },
      ]);
    });

    it("decodes escape bytes within each continued piece before joining SQL and keeps undecodable commands built", () => {
      for (const escape of ["\\12", "\\xa"]) {
        const text = `EXECUTE E'SELECT --${escape}'\n  '1, profile_id FROM public.donors';`;
        expect(dynamicSqlSites(text)).toEqual([{ constant: true, line: 1 }]);
        expect(kinds("function.sql", text)).toContain("dynamic-sql");
        expect(scanText("function.sql", text)).toContainEqual(
          expect.objectContaining({
            kind: "dynamic-sql",
            table: "donors",
            line: 1,
          }),
        );
      }

      expect(dynamicSqlSites("EXECUTE E'SELECT '\n  '\\303\\251';")).toEqual([
        { constant: false, line: 1 },
      ]);
    });

    it("calls a site constant only when the evaluator that rebuilds its text rebuilds the whole statement, so a format() with too few arguments, a NULL operand or a row of literals is built, and a dollar-quoted literal before the semicolon is constant (thread 4879256136)", () => {
      expect(
        sites([
          "BEGIN",
          "  EXECUTE 'SELECT 1 FROM public.parties WHERE pa' || 'rty_id IS NULL';",
          "  EXECUTE $q$SELECT 1 FROM public.parties$q$;",
          "  EXECUTE format('SELECT %2$s FROM public.parties', 'id');",
          "  EXECUTE 'SELECT 1' || NULL;",
          "  EXECUTE ('SELECT 1', 'x');",
          "  EXECUTE concat_ws(' ', 'SELECT', 1::text, 'FROM public.parties');",
          "END",
        ]),
      ).toEqual([
        "6 constant",
        "7 constant",
        "8 built",
        "9 built",
        "10 built",
        "11 constant",
      ]);
    });
  });

  it("ignores comments, other tables' columns and the replacement reads", () => {
    expect(
      kinds(
        "packages/api/src/a.ts",
        [
          "// it reads memberships, never profiles.role or donors.profile_id",
          `await client.from("profiles").select("id, email, display_name").in("id", ids);`,
          `await client.from("account_links").select("party_id").in("user_id", ids);`,
          `await client.from("eve_threads").select("profile_id").eq("tenant_id", t);`,
          `await client.from("donors").select("id, party_id").in("party_id", parties);`,
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("scans live source only, never migration history or tests", () => {
    expect(isScanned("packages/api/src/email/consent.ts")).toBe(true);
    expect(isScanned("supabase/seed.sql")).toBe(true);
    expect(
      isScanned("supabase/migrations/20261201030000_wp8b_contract.sql"),
    ).toBe(false);
    expect(isScanned("tests/unit/packages/api/email/consent.test.ts")).toBe(
      false,
    );
  });

  it("fails a retirement entry that no longer matches anything", () => {
    const { stale, unallowed } = evaluated.parse(
      evaluate(
        [],
        [
          {
            path: "packages/x.ts",
            references: [
              { kind: "chain", table: "donors", text: "x", uses: [] },
            ],
            reason: "test",
          },
        ],
      ),
    );

    expect(unallowed).toEqual([]);
    expect(stale.map((entry: { path: string }) => entry.path)).toEqual([
      "packages/x.ts",
    ]);
  });

  it("allows only the references a retirement entry pins: a read added to an allowed file, a pinned reference that is gone and a pinned kind with no finding each fail (review of T-A4, the additional allowed-file read; the allowed file it read, the demo clean-up, is retired (FR-32), so its three legacy reads and their pins are a fixture here)", () => {
    const file = "packages/api/src/auth/legacy-fallback.ts";

    const lines = [
      'supabase.from("missionaries").select("id").eq("profile_id", userId),',
      'supabase.from("donors").select("id").eq("profile_id", userId),',
      'supabase.from("profiles").select("tenant_id").eq("id", userId),',
    ];

    const source = [
      "const [legacyMissionaries, legacyDonors, profileRows] = await Promise.all([",
      ...lines.flatMap((line) => ["  rowsOf(", `    ${line}`, "  ),"]),
      "]);",
    ].join("\n");

    const entries = [
      {
        path: file,
        references: [
          {
            kind: "chain",
            table: "missionaries",
            text: lines[0],
            uses: ["eq:profile_id"],
          },
          {
            kind: "chain",
            table: "donors",
            text: lines[1],
            uses: ["eq:profile_id"],
          },
          {
            kind: "chain",
            table: "profiles",
            text: lines[2],
            uses: ["select:tenant_id"],
          },
        ],
        reason: "test",
      },
    ];

    const findings = scanText(file, source);

    const described = (
      list: { line?: number; kind: string; table: string }[],
    ) => list.map((item) => `${item.line ?? "-"} ${item.kind} ${item.table}`);

    expect(evaluate(findings, entries)).toEqual({ stale: [], unallowed: [] });

    const added = evaluate(
      scanText(file, `db.from("profiles").select("role")\n${source}`),
      entries,
    );

    expect(described(evaluated.parse(added).unallowed)).toEqual([
      "1 chain profiles",
    ]);
    expect(added.stale).toEqual([]);

    const gone = evaluate(
      findings.filter(
        (finding: { table: string }) => finding.table !== "donors",
      ),
      entries,
    );

    expect(gone.unallowed).toEqual([]);
    expect(described(gone.stale)).toEqual(["- chain donors"]);

    const text = `client.from("donors").select("profile_id");`;

    const unused = evaluate(scanText("packages/x.ts", text), [
      {
        path: "packages/x.ts",
        references: [
          { kind: "chain", table: "donors", text, uses: ["select:profile_id"] },
          { kind: "fk-hint", table: "donors_profile_id_fkey", text, uses: [] },
        ],
        reason: "test",
      },
    ]);

    expect(unused.unallowed).toEqual([]);
    expect(described(unused.stale)).toEqual([
      "- fk-hint donors_profile_id_fkey",
    ]);
  });

  it("fails a pinned chain that gains a legacy operation on another line, while the same chain moved or re-wrapped stays allowed (thread 4879256150)", () => {
    const file = "packages/api/src/a.ts";

    const source = `
        await db
          .from("missionaries")
          .select("id")
          .eq("profile_id", auth.profileId)
          .maybeSingle();
        await db
          .from("missionaries")
          .select("worker_public_name")
          .eq("profile_id", auth.profileId)
          .single();
    `;

    const pin = () => ({
      kind: "chain",
      table: "missionaries",
      text: '.from("missionaries")',
      uses: ["eq:profile_id"],
    });

    const entries = [
      { path: file, references: [pin(), pin()], reason: "test" },
    ];

    const described = (list: { kind: string; table: string }[]) =>
      list.map((item) => `${item.kind} ${item.table}`);

    const anchor = '.eq("profile_id", auth.profileId)';
    expect(source.split(anchor)).toHaveLength(3);

    const grown = evaluate(
      scanText(
        file,
        source.replace(anchor, `${anchor}\n          .order("profile_id")`),
      ),
      entries,
    );

    expect(described(evaluated.parse(grown).unallowed)).toEqual([
      "chain missionaries",
    ]);
    expect(described(grown.stale)).toEqual(["chain missionaries"]);

    const moved = evaluate(
      scanText(
        file,
        `\n\n${source.replace(anchor, '.eq(\n            "profile_id",\n            auth.profileId,\n          )')}`,
      ),
      entries,
    );

    expect(moved).toEqual({ stale: [], unallowed: [] });

    const seed = "supabase/x.sql";

    const insert = (columns: string[]) =>
      [
        "INSERT INTO public.profiles (",
        "  id,",
        ...columns.map((column) => `  ${column},`),
        "  email",
        ") VALUES ($1, $2, $3, $4);",
      ].join("\n");

    const pinToday = z
      .array(
        z.object({
          kind: z.string(),
          table: z.string(),
          text: z.string(),
          uses: z.array(z.string()),
        }),
      )
      .parse(scanText(seed, insert(["role"])));

    const written = evaluate(scanText(seed, insert(["role", "tenant_id"])), [
      { path: seed, reason: "test", references: pinToday },
    ]);

    expect(described(evaluated.parse(written).unallowed)).toEqual([
      "sql-write profiles",
    ]);
  });

  it("finds no legacy read in scripts/cms/verify-local.mjs, which reads only the seed profile's email, and keeps no retirement entry for it (ruling of 11 Dec on T-A4)", () => {
    const file = "scripts/cms/verify-local.mjs";

    const source = readFileSync(
      fileURLToPath(new URL(`../../../${file}`, import.meta.url)),
      "utf-8",
    );

    expect(scanText(file, source)).toEqual([]);
    expect(
      RELEASE_12_RETIREMENT_LIST.map((entry: { path: string }) => entry.path),
    ).not.toContain(file);
  });

  it("gives every retirement entry a reason the contract release can act on, and every pinned reference the legacy operations it carries (thread 4879256150)", () => {
    for (const entry of RELEASE_12_RETIREMENT_LIST) {
      expect(entry.reason.length).toBeGreaterThan(40);
      expect(entry.references.length).toBeGreaterThan(0);

      for (const reference of entry.references) {
        expect(Object.keys(reference).sort()).toEqual([
          "kind",
          "table",
          "text",
          "uses",
        ]);

        const { kind, text, uses } = z
          .object({
            kind: z.string(),
            text: z.string(),
            uses: z.array(z.string()),
          })
          .parse(reference);

        expect(text.length).toBeGreaterThan(10);
        expect(uses.length > 0).toBe(kind !== "sql-column");
      }
    }
  });

  it("no longer rescans per DECLARE or per write: four times the statements, SET targets, row reads and DECLARE sections with no BEGIN take well under sixteen times as long (review of T-A4, the rescans; not a bound on one statement's subqueries, review thread 4883899982)", () => {
    const text = (n: number) =>
      [
        "DECLARE v public.donors%ROWTYPE; BEGIN",
        ...Array.from(
          { length: n },
          (_, i) =>
            `UPDATE public.parties SET display_name = 'x${i}' WHERE id = $1; PERFORM v.party_id;`,
        ),
        "RETURN v.profile_id; END;",
        ...Array.from({ length: n }, (_, i) => `DECLARE v${i} int;`),
      ].join("\n");

    const fastest = (source: string) =>
      Math.min(
        ...[0, 1, 2].map(() => {
          const start = performance.now();
          scanText("function.sql", source);

          return performance.now() - start;
        }),
      );

    const small = fastest(text(1000));
    const large = fastest(text(4000));
    expect(large / small).toBeLessThan(8);
  }, 120_000);

  describe("worker-keyed missionary_id on the five login-keyed tables (AL-2678)", () => {
    const workerKeyedTables = [
      "donors",
      "posts",
      "follows",
      "follower_requests",
      "missionary_tasks",
    ] as const;

    it("covers missionary_id on all five worker-keyed tables without adding ledger tables", () => {
      const legacy: Record<string, readonly string[]> = LEGACY_COLUMNS;

      for (const table of workerKeyedTables) {
        expect(legacy[table], table).toContain("missionary_id");
      }

      expect(legacy.donations).toBeUndefined();
      expect(legacy.donor_pledges).toBeUndefined();
      expect(legacy.funds).toBeUndefined();
      expect(legacy.campaigns).toBeUndefined();
      expect(legacy.missionaries).not.toContain("missionary_id");
    });

    it("flags .from() chains naming missionary_id on all five worker-keyed tables and ignores ledger chains and nested ledger embeds", () => {
      for (const table of workerKeyedTables) {
        expect(
          scanText(
            "packages/api/src/a.ts",
            `await client.from("${table}").select("id, missionary_id").eq("tenant_id", t);`,
          ),
          table,
        ).toMatchObject([
          { kind: "chain", table, uses: ["select:missionary_id"] },
        ]);
      }

      expect(
        kinds(
          "packages/api/src/a.ts",
          `await client.from("posts").eq("missionary_id", userId);`,
        ),
      ).toEqual(["chain"]);
      expect(
        kinds(
          "packages/api/src/a.ts",
          [
            `await client.from("donations").eq("missionary_id", workerId);`,
            `await client.from("donor_pledges").select("id, missionary_id").eq("missionary_id", workerId);`,
            `await client.from("funds").select("id, missionary_id").eq("tenant_id", t);`,
            `await client.from("campaigns").select("id, missionary_id").eq("tenant_id", t);`,
            `await client.from("donors").select("id, donations(id, missionary_id)").eq("tenant_id", t);`,
            `await client.from("posts").select("id, ministry_assignment_id").eq("ministry_assignment_id", workerId);`,
          ].join("\n"),
        ),
      ).toEqual([]);
    });

    it("flags posts!...(missionary_id) and other worker-keyed embeds while leaving ledger embeds alone", () => {
      expect(
        scanText(
          "packages/api/src/admin/comments/index.ts",
          `await client.from("post_comments").select("id, post:posts!post_comments_same_tenant_post_fkey!inner(id, content, missionary_id, tenant_id)");`,
        ),
      ).toMatchObject([
        { kind: "embed", table: "posts", uses: ["missionary_id"] },
      ]);
      expect(
        scanText(
          "packages/api/src/posts/select.ts",
          `const S = "id, post:posts!post_id(id, missionary_id)";`,
        ),
      ).toMatchObject([
        { kind: "embed", table: "posts", uses: ["missionary_id"] },
      ]);
      expect(
        scanText(
          "packages/api/src/a.ts",
          `await client.from("post_comments").select("id, posts(id, missionary_id)");`,
        ),
      ).toMatchObject([
        { kind: "embed", table: "posts", uses: ["missionary_id"] },
      ]);
      expect(
        scanText(
          "packages/api/src/a.ts",
          `await client.from("donor_activities").select("id, donor:${["donors", "donor_id"].join("!")}(id, missionary_id)");`,
        ),
      ).toMatchObject([
        { kind: "embed", table: "donors", uses: ["missionary_id"] },
      ]);
      expect(
        kinds(
          "packages/api/src/a.ts",
          [
            `await client.from("post_comments").select("id, post:posts!post_id(id, donations(id, missionary_id))");`,
            `await client.from("donors").select("id, donations:donations!donor_id(id, missionary_id)");`,
            `await client.from("post_comments").select("id, post:posts!post_comments_same_tenant_post_fkey!inner(id, content, ministry_assignment_id, tenant_id)");`,
          ].join("\n"),
        ),
      ).toEqual([]);
    });

    it("flags missionary_id foreign-key hints on the five tables and leaves ledger missionary_id hints alone", () => {
      for (const table of workerKeyedTables) {
        expect(
          kinds(
            "packages/api/src/a.ts",
            `client.from("${table}").select("id, author:profiles!${table}_missionary_id_fkey(id)");`,
          ),
          `${table}_missionary_id_fkey`,
        ).toEqual(["fk-hint"]);
        expect(
          kinds(
            "packages/api/src/a.ts",
            `client.from("${table}").select("id, author:profiles!missionary_id(id)");`,
          ),
          `${table} -> profiles!missionary_id`,
        ).toEqual(["fk-hint"]);
        expect(
          kinds(
            "packages/api/src/a.ts",
            `client.from("profiles").select("id, rows:${table}!missionary_id(id)");`,
          ),
          `profiles -> ${table}!missionary_id`,
        ).toEqual(["fk-hint"]);
      }

      expect(
        kinds(
          "packages/api/src/a.ts",
          [
            `client.from("donations").select("id, missionary:missionaries!missionary_id(id)");`,
            `client.from("donations").select("id, author:profiles!missionary_id(id)");`,
            `client.from("donor_pledges").select("id, missionary:missionaries!donor_pledges_missionary_id_fkey(id)");`,
          ].join("\n"),
        ),
      ).toEqual([]);
    });

    it("flags SQL inserts, updates and reads naming missionary_id on the five tables (including the seed follows insert) and leaves ledger SQL and live tenant_id alone", () => {
      expect(
        scanText(
          "supabase/seed.sql",
          `INSERT INTO public.follows (id, tenant_id, donor_id, missionary_id, ministry_assignment_id) VALUES ($1, $2, $3, $4, $5);`,
        ),
      ).toMatchObject([
        { kind: "sql-write", table: "follows", uses: ["missionary_id"] },
      ]);

      for (const table of workerKeyedTables) {
        expect(
          scanText(
            "supabase/a.sql",
            `INSERT INTO public.${table} (id, tenant_id, missionary_id) VALUES ($1, $2, $3);`,
          ),
          `insert ${table}`,
        ).toMatchObject([
          { kind: "sql-write", table, uses: ["missionary_id"] },
        ]);
        expect(
          scanText(
            "supabase/a.sql",
            `SELECT t.id FROM public.${table} AS t WHERE t.missionary_id = $1;`,
          ),
          `select ${table}`,
        ).toMatchObject([{ kind: "sql-column", table }]);
      }

      expect(
        kinds(
          "supabase/seed.sql",
          [
            `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, amount) VALUES ($1, $2, $3, $4, 100);`,
            `INSERT INTO public.donor_pledges (id, tenant_id, donor_id, missionary_id, amount) VALUES ($1, $2, $3, $4, 100);`,
            `INSERT INTO public.funds (id, tenant_id, name, missionary_id) VALUES ($1, $2, 'F', $3);`,
            `INSERT INTO public.campaigns (id, tenant_id, title, missionary_id) VALUES ($1, $2, 'C', $3);`,
            `INSERT INTO public.member_care_activities (id, tenant_id, missionary_id, type) VALUES ($1, $2, $3, 'check_in');`,
            `SELECT p.id FROM public.profiles AS p WHERE EXISTS (SELECT 1 FROM public.posts AS po WHERE tenant_id = $1);`,
          ].join("\n"),
        ),
      ).toEqual([]);
    });

    it("flags NEW.missionary_id in triggers on the five worker-keyed tables and not in a trigger on public.donations", () => {
      const triggerFn = [
        "CREATE FUNCTION private.check_worker() RETURNS trigger LANGUAGE plpgsql AS $$",
        "BEGIN",
        "  IF NEW.missionary_id IS DISTINCT FROM OLD.missionary_id THEN",
        "    RETURN NEW;",
        "  END IF;",
        "  RETURN NEW;",
        "END $$;",
      ].join("\n");

      for (const table of workerKeyedTables) {
        expect(triggerRowFindings(triggerFn, table), table).toEqual([
          { kind: "trigger-row", line: 3, table },
          { kind: "trigger-row", line: 3, table },
        ]);
      }

      expect(triggerRowFindings(triggerFn, "donations")).toEqual([]);
      expect(triggerRowFindings(triggerFn, "donor_pledges")).toEqual([]);
      expect(triggerRowFindings(triggerFn, "funds")).toEqual([]);
    });
  });

  it("leaves no live reference in the repository outside the retirement list", () => {
    const { stale, unallowed } = z
      .object({
        stale: evaluated.shape.stale,
        unallowed: z.array(
          z.object({ path: z.string(), line: z.number(), kind: z.string() }),
        ),
      })
      .parse(evaluate(scanRepository()));

    expect(
      unallowed.map(
        (finding) => `${finding.path}:${finding.line} ${finding.kind}`,
      ),
    ).toEqual([]);
    expect(stale).toEqual([]);
  }, 180_000);
});
