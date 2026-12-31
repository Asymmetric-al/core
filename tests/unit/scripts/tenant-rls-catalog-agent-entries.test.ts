import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  AGENT_ENTRIES_WITHOUT_ENTITY,
  AGENT_TOKEN_READERS,
  agentOpeningExceptions,
} from "../../../scripts/verify/command-entry-boundaries.mjs";
import {
  entryStatement,
  evaluateTenantRlsCatalog,
  outerBlockHasHandler,
  runTenantRlsCatalogGate,
  stripComments,
} from "../../../scripts/verify/tenant-rls-catalog.mjs";

const OPENING =
  "tenant_guard.begin_agent_command(p_tenant_id uuid, p_access_digest bytea, p_address text, p_capability text)";

const ENTRY =
  "tenant_guard.agent_read_example(p_tenant_id uuid, p_access_digest bytea, p_address text)";

const READER = "public.agent_read_example(p_access_digest bytea)";

const OPENING_BODY =
  /^CREATE FUNCTION tenant_guard\.begin_agent_command\([\s\S]*?^AS \$\$([\s\S]*?)\$\$;/m.exec(
    readFileSync(
      new URL(
        "../../../supabase/migrations/20270357366430_al2898_begin_agent_command.sql",
        import.meta.url,
      ),
      "utf-8",
    ),
  )?.[1] ?? "";

const CALL =
  "v_agent := tenant_guard.begin_agent_command(p_tenant_id, p_access_digest, p_address, 'accounting.view');";

const ENTRY_BODY = `
DECLARE
  v_agent tenant_guard.agent_command;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  ${CALL}
  IF v_agent.refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', v_agent.refusal);
  END IF;
  RETURN private.example(v_agent.person, v_agent.legal_entity_id);
END;
`;

const REFUSED =
  "RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', v_agent.refusal);";

const WORK = "RETURN private.example(v_agent.person, v_agent.legal_entity_id);";

const READER_BODY =
  "SELECT token.tenant_id FROM authz.agent_tokens AS token WHERE token.access_digest = p_access_digest";

type Overrides = Partial<
  Record<"function" | "schema" | "owner" | "language" | "body", string> &
    Record<
      "definer" | "authenticated" | "service_role" | "anon" | "public_execute",
      boolean
    >
>;

const entry = (over: Overrides = {}) => ({
  function: ENTRY,
  schema: "tenant_guard",
  owner: "tenant_guard",
  definer: true,
  language: "plpgsql",
  authenticated: false,
  service_role: true,
  anon: false,
  public_execute: false,
  body: ENTRY_BODY,
  ...over,
});

const opening = (over: Overrides = {}) =>
  entry({
    function: OPENING,
    owner: "postgres",
    definer: false,
    service_role: false,
    body: OPENING_BODY,
    ...over,
  });

const wrapper = (body: string) => ({
  function: READER,
  schema: "public",
  definer: false,
  search_path: '""',
  language: "plpgsql",
  authenticated: false,
  anon: false,
  public_execute: false,
  service_role: true,
  body,
});

const run = (
  commands: object[],
  {
    wrappers = [],
    readers = [],
    relations = [],
  }: { wrappers?: object[]; readers?: object[]; relations?: object[] } = {},
) =>
  evaluateTenantRlsCatalog(
    {
      tables: [],
      definers: [],
      commands,
      wrappers,
      agent_token_readers: readers,
      agent_token_relations: relations,
      grants: [],
      policies: [],
      published: [],
    },
    { entries: [] },
    { entries: [] },
    { entries: [] },
    [],
    { entries: [] },
    [],
    { entries: [], reviewed: {} },
  ).failures.map(
    (failure: { code: string; function?: string; relation?: string }) =>
      `${failure.code} ${failure.function ?? failure.relation}`,
  );

describe("AL-2898: only an agent's entry opens with tenant_guard.begin_agent_command", () => {
  it("passes the reviewed opening alone, and an entry of the one shape", () => {
    expect(OPENING_BODY).toContain("tenant_guard.lock_live_agent(");
    expect(run([opening()])).toEqual([]);
    expect(run([opening(), entry()])).toEqual([]);
  });

  it("fails an entry when no opening stands beside it", () => {
    expect(run([entry()])).toContain(`COMMAND_EXCEPTION_UNREVIEWED ${OPENING}`);
  });

  it.each([
    [
      "one check left its body",
      {
        body: OPENING_BODY.replace(
          "AND v_connection.legal_entity_id = ANY (authz.assignment_legal_entities(v_person.assignment_id))",
          "",
        ),
      },
    ],
    ["it is SECURITY DEFINER", { definer: true }],
    ["the guard owns it", { owner: "tenant_guard" }],
    ["it is SQL", { language: "sql" }],
    ["service_role may execute it", { service_role: true }],
    ["authenticated may execute it", { authenticated: true }],
    ["anon may execute it", { anon: true }],
    ["PUBLIC may execute it", { public_execute: true }],
  ])("fails the opening when %s", (_name, over) => {
    expect(run([opening(over)])).toContain(
      `COMMAND_EXCEPTION_UNREVIEWED ${OPENING}`,
    );
  });

  it("fails a second opening of the same name", () => {
    expect(
      run([
        opening(),
        opening({
          function: "tenant_guard.begin_agent_command(p_tenant_id uuid)",
        }),
      ]),
    ).toContain(`COMMAND_EXCEPTION_UNREVIEWED ${OPENING}`);
  });

  it.each([
    ["postgres owns it", { owner: "postgres" }],
    ["it is SECURITY INVOKER", { definer: false }],
    ["a signed-in person may execute it too", { authenticated: true }],
    [
      "only a signed-in person may execute it",
      { authenticated: true, service_role: false },
    ],
    ["service_role may not execute it", { service_role: false }],
    ["anon may execute it", { anon: true }],
    ["PUBLIC may execute it", { public_execute: true }],
    ["it is SQL", { language: "sql" }],
    ["it stands in the operators' schema", { schema: "platform" }],
  ])("fails an entry when %s", (_name, over) => {
    expect(run([opening(), entry(over)])).toContain(
      `AGENT_ENTRY_SHAPE ${ENTRY}`,
    );
  });

  it.each([
    [
      "does not enter first",
      ["  PERFORM tenant_guard.enter(p_tenant_id);\n", ""],
    ],
    [
      "opens for another organization than it entered",
      ["begin_agent_command(p_tenant_id", "begin_agent_command(p_other_id"],
    ],
    [
      "does something between the two",
      [CALL, `PERFORM pg_catalog.pg_sleep(0);\n  ${CALL}`],
    ],
    ["takes its right from an argument", ["'accounting.view'", "p_capability"]],
    [
      "names a right that does not exist",
      ["'accounting.view'", "'accounting.veiw'"],
    ],
    ["builds its right", ["'accounting.view'", "'accounting.' || p_address"]],
    [
      "does not look at the refusal",
      ["IF v_agent.refusal IS NOT NULL THEN", "IF p_address IS NULL THEN"],
    ],
    [
      "goes on after a refusal",
      ["    RETURN pg_catalog.jsonb", "    PERFORM pg_catalog.jsonb"],
    ],
    [
      "gives the refusal as one row and goes on",
      [REFUSED, REFUSED.replace("RETURN", "RETURN NEXT")],
    ],
    [
      "gives the refusal as a query and goes on",
      [REFUSED, REFUSED.replace("RETURN", "RETURN QUERY SELECT")],
    ],
    [
      "answers a refusal with data",
      [REFUSED, "RETURN private.example(p_tenant_id);"],
    ],
    [
      "adds data to a refusal",
      [REFUSED, REFUSED.replace(";", " || private.example(p_tenant_id);")],
    ],
    [
      "gives another reason than the opening",
      [REFUSED, REFUSED.replace("v_agent.refusal", "p_address")],
    ],
    [
      "does more before the end of the refusal",
      [`${REFUSED}\n  END IF;`, `${REFUSED}\n  ELSE NULL; END IF;`],
    ],
    [
      "opens a second time with another right",
      [
        "  RETURN private.",
        `  ${CALL.replace("accounting.view", "accounting.release")}\n  RETURN private.`,
      ],
    ],
    [
      "reads another Legal Entity than the connection's",
      ["v_agent.legal_entity_id", "p_entity"],
    ],
    ["reads every Legal Entity", ["v_agent.legal_entity_id", "NULL"]],
    [
      "names the connection's Legal Entity only in a string",
      ["v_agent.legal_entity_id", "'v_agent.legal_entity_id'"],
    ],
    [
      "changes the opening's answer",
      [WORK, `v_agent.legal_entity_id := p_address;\n  ${WORK}`],
    ],
    [
      "changes the opening's answer with an equals sign",
      [WORK, `v_agent.legal_entity_id = p_address;\n  ${WORK}`],
    ],
    [
      "changes the opening's answer inside a branch",
      [WORK, `IF true THEN v_agent.person = NULL; END IF;\n  ${WORK}`],
    ],
    [
      "changes the opening's answer by its quoted name",
      [WORK, `"v_agent".person := NULL;\n  ${WORK}`],
    ],
    [
      "selects into the opening's answer",
      [WORK, `SELECT 1, 2 INTO v_more, v_agent.legal_entity_id;\n  ${WORK}`],
    ],
    [
      "loops over the opening's answer",
      [WORK, `FOR v_agent IN SELECT 1 LOOP NULL; END LOOP;\n  ${WORK}`],
    ],
    [
      "hides the opening's answer behind another of its name",
      [WORK, `DECLARE v_agent RECORD; BEGIN ${WORK} END;`],
    ],
    [
      "gives the opening's answer a second name",
      [
        "agent_command;\nBEGIN",
        "agent_command;\n  v_same ALIAS FOR v_agent;\nBEGIN",
      ],
    ],
    [
      "does work before its body begins",
      ["agent_command;\nBEGIN", "agent_command;\n  v_more INT := 1;\nBEGIN"],
    ],
    [
      "catches its own errors",
      ["\nEND;\n", "\nEXCEPTION WHEN OTHERS THEN\n  RETURN NULL;\nEND;\n"],
    ],
    [
      "opens in a nested block",
      [CALL, `BEGIN ${CALL} EXCEPTION WHEN OTHERS THEN NULL; END;`],
    ],
  ] as const)("fails an entry that %s", (_name, [text, other]) => {
    const body = ENTRY_BODY.replace(text, other);
    expect(body).not.toBe(ENTRY_BODY);
    expect(run([opening(), entry({ body })])).toContain(
      `AGENT_ENTRY_SHAPE ${ENTRY}`,
    );
  });

  it("fails an entry that takes a Legal Entity from its caller, also as a second choice", () => {
    const signature = ENTRY.replace(")", ", p_legal_entity_id uuid)");

    for (const chosen of [
      "v_agent.legal_entity_id",
      "COALESCE(p_legal_entity_id, v_agent.legal_entity_id)",
    ]) {
      expect(
        run([
          opening(),
          entry({
            function: signature,
            body: ENTRY_BODY.replace("v_agent.legal_entity_id", chosen),
          }),
        ]),
      ).toEqual([`AGENT_ENTRY_SHAPE ${signature}`]);
    }
  });

  it("passes an entry that compares the opening's answer without changing it", () => {
    expect(
      run([
        opening(),
        entry({
          body: ENTRY_BODY.replace(
            WORK,
            `IF v_agent.legal_entity_id = p_address THEN RETURN NULL; END IF;\n  ${WORK}`,
          ),
        }),
      ]),
    ).toEqual([]);
  });

  it("passes an entry without a Legal Entity only when the reviewed list says why", () => {
    const body = ENTRY_BODY.replace(", v_agent.legal_entity_id", "");

    const judge = (withoutEntity?: Record<string, string>) =>
      agentOpeningExceptions(
        {
          commands: [opening(), entry({ body })],
          wrappers: [],
          tokenReaders: [],
        },
        {
          withoutEntity,
          stripComments,
          entryStatement,
          outerBlockHasHandler,
        },
      ).failures.map(({ code }: { code: string }) => code);

    expect(Object.keys(AGENT_ENTRIES_WITHOUT_ENTITY)).toEqual([
      "tenant_guard.agent_can_view_accounting(p_tenant_id uuid, p_access_digest bytea, p_address text)",
    ]);
    expect(judge()).toEqual(["AGENT_ENTRY_SHAPE"]);
    expect(judge({ [ENTRY]: " " })).toEqual(["AGENT_ENTRY_SHAPE"]);
    expect(judge({ [ENTRY]: "it writes no entity's facts" })).toEqual([]);
  });

  it("fails a wrapper that opens by itself, and not one that says so in a comment", () => {
    expect(
      run([opening()], {
        wrappers: [wrapper(ENTRY_BODY)],
      }),
    ).toContain(`AGENT_ENTRY_SHAPE ${READER}`);
    expect(
      run([
        opening(),
        entry({
          body: "-- begin_agent_command\nBEGIN PERFORM tenant_guard.enter(p_tenant_id); END;",
        }),
      ]),
    ).toEqual([]);
  });
});

describe("AL-2898: service_role finds a token through the listed functions only", () => {
  type Limit = {
    statement_timeout?: string;
    lock_timeout?: string;
    because?: string;
  };

  const LIMITS = { statement_timeout: "5s", lock_timeout: "2s" };

  const reader = {
    function: READER,
    settings: ['search_path=""', "statement_timeout=5s", "lock_timeout=2s"],
    body: READER_BODY,
  };

  const judge = (readers: Record<string, Limit>, tokenReaders: object[]) =>
    agentOpeningExceptions(
      { commands: [], wrappers: [], tokenReaders },
      {
        readers,
        entryStatement: () => null,
        outerBlockHasHandler: () => false,
      },
    ).failures.map(({ code }: { code: string }) => code);

  const LIMITED_BY_WRAPPER: unknown = expect.stringContaining(
    "public.take_agent_request",
  );

  it("lists only the reads, request counter, exchanges, revocation and bounded maintenance with their own limits", () => {
    const limits = { statement_timeout: "8s", lock_timeout: "7s" };
    const expected: Record<string, Limit> = {};

    for (const [name, args] of [
      [
        "exchange_agent_code",
        "p_code_digest bytea, p_client_id text, p_redirect_uri text, p_challenge text, p_address text, p_access_digest bytea, p_refresh_digest bytea",
      ],
      [
        "exchange_agent_refresh",
        "p_refresh_digest bytea, p_client_id text, p_address text, p_access_digest bytea, p_new_refresh_digest bytea",
      ],
      ["end_agent_connection_by_token", "p_digest bytea, p_client_id text"],
    ] as const) {
      expected[`public.${name}(${args})`] = limits;
      expected[`tenant_guard.${name}(p_tenant_id uuid, ${args})`] = {
        because:
          "The public wrapper sets the limits on the outer statement. The guard schema is not exposed.",
      };
    }

    expected["public.trim_agent_credentials(p_limit integer)"] = {
      because:
        "Maintenance deletes a bounded batch with SKIP LOCKED, outside the queues, and holds no live credential.",
    };
    expect(AGENT_TOKEN_READERS).toEqual({
      "public.agent_can_view_accounting(p_access_digest bytea, p_address text)":
        LIMITS,
      "public.agent_read_accounting_report(p_access_digest bytea, p_address text, p_first_month date, p_last_month date)":
        LIMITS,
      "public.agent_read_accounting_report_gaps(p_access_digest bytea, p_address text, p_last_month date)":
        LIMITS,
      "public.take_agent_request(p_access_digest bytea, p_address text)":
        LIMITS,
      "tenant_guard.take_agent_request(p_tenant_id uuid, p_access_digest bytea, p_address text)":
        { because: LIMITED_BY_WRAPPER },
      ...expected,
    });
  });

  it("also protects the table that holds the codes", () => {
    expect(
      judge({}, [
        {
          ...reader,
          body: "SELECT code_digest FROM authz.agent_authorization_requests",
        },
      ]),
    ).toEqual(["AGENT_TOKEN_READER"]);
  });

  it("fails a further reader, and not one that only mentions the table in a comment", () => {
    expect(run([], { readers: [reader] })).toContain(
      `AGENT_TOKEN_READER ${READER}`,
    );
    expect(
      run([], {
        readers: [{ ...reader, body: "/* authz.agent_tokens */ SELECT 1" }],
      }),
    ).not.toContain(`AGENT_TOKEN_READER ${READER}`);
  });

  it("passes a listed reader, and fails a list entry that reads no token", () => {
    expect(judge({ [READER]: LIMITS }, [reader])).toEqual([]);
    expect(
      judge({ [READER]: LIMITS }, [{ ...reader, body: "SELECT 1" }]),
    ).toEqual(["AGENT_TOKEN_READER_STALE"]);
  });

  it.each([
    ["has no limits", ['search_path=""']],
    ["may run without an end", ['search_path=""', "lock_timeout=2s"]],
    ["may wait without an end", ['search_path=""', "statement_timeout=5s"]],
    ["may run for longer", ["statement_timeout=50s", "lock_timeout=2s"]],
    ["may wait for longer", ["statement_timeout=5s", "lock_timeout=20s"]],
    ["says 0, which is no limit", ["statement_timeout=0", "lock_timeout=2s"]],
  ])("fails a listed reader that %s", (_name, settings) => {
    expect(judge({ [READER]: LIMITS }, [{ ...reader, settings }])).toEqual([
      "AGENT_TOKEN_READER_LIMIT",
    ]);
  });

  it("lets a reader go without limits only for a written reason, and never lets the list leave one out", () => {
    const free = { ...reader, settings: ['search_path=""'] };

    expect(judge({ [READER]: { because: "a clean-up" } }, [free])).toEqual([]);

    for (const limits of [
      { because: " " },
      {},
      { statement_timeout: "5s" },
      { lock_timeout: "2s" },
    ]) {
      expect(judge({ [READER]: limits }, [reader])).toEqual([
        "AGENT_TOKEN_READER_LIMIT",
      ]);
    }
  });

  it("fails a view or a rule that names the table", () => {
    expect(
      run([], {
        relations: [
          { relation: "public.tokens_seen", body: READER_BODY },
          { relation: "public.other", body: "SELECT 'agent_tokenizer'" },
        ],
      }),
    ).toEqual(["AGENT_TOKEN_RELATION public.tokens_seen"]);
  });

  describe("whoever calls an agent's entry, however it finds the organization", () => {
    const BY_SLUG = "public.read_by_slug(p_slug text)";

    const SLUG_BODY =
      "BEGIN RETURN tenant_guard.agent_read_example((SELECT t.id FROM public.tenants AS t WHERE t.slug = p_slug), p_access_digest, p_address); END;";

    const NO_LIMITS = ['search_path=""'];

    const caller = (settings: string[], body = SLUG_BODY) => ({
      ...wrapper(body),
      function: BY_SLUG,
      settings,
    });

    const judged = (
      wrappers: object[],
      readers: Record<string, Limit> = {},
      commands: object[] = [opening(), entry()],
    ) =>
      agentOpeningExceptions(
        { commands, wrappers, tokenReaders: [] },
        { readers, stripComments, entryStatement, outerBlockHasHandler },
      ).failures.map(
        (failure: { code: string; function?: string }) =>
          `${failure.code} ${failure.function}`,
      );

    it("fails a wrapper that stands in no list, with and without limits", () => {
      for (const settings of [NO_LIMITS, reader.settings]) {
        expect(judged([caller(settings)])).toEqual([
          `AGENT_TOKEN_READER ${BY_SLUG}`,
        ]);
      }
    });

    it("fails a listed wrapper without its limits, and passes it with them", () => {
      expect(judged([caller(NO_LIMITS)], { [BY_SLUG]: LIMITS })).toEqual([
        `AGENT_TOKEN_READER_LIMIT ${BY_SLUG}`,
      ]);
      expect(judged([caller(reader.settings)], { [BY_SLUG]: LIMITS })).toEqual(
        [],
      );
    });

    it("asks the same of a caller of the limit, and of a quoted or unqualified name", () => {
      const limit = entry({
        function:
          "tenant_guard.count_example(p_tenant_id uuid, p_access_digest bytea)",
        body: READER_BODY,
      });

      const counts = SLUG_BODY.replace("agent_read_example", "count_example");

      expect(judged([caller(NO_LIMITS, counts)], {}, [limit])).toEqual([
        `AGENT_TOKEN_READER ${BY_SLUG}`,
      ]);

      for (const name of [
        '"tenant_guard" . "agent_read_example"',
        "agent_read_example",
      ]) {
        expect(
          judged([
            caller(
              NO_LIMITS,
              SLUG_BODY.replace("tenant_guard.agent_read_example", name),
            ),
          ]),
        ).toEqual([`AGENT_TOKEN_READER ${BY_SLUG}`]);
      }
    });

    it("fails a function of the command schemas that calls an entry", () => {
      const inner = entry({
        function: "tenant_guard.read_by_slug(p_slug text)",
        body: SLUG_BODY,
      });

      expect(judged([], {}, [opening(), entry(), inner])).toEqual([
        `AGENT_TOKEN_READER ${inner.function}`,
      ]);
    });

    it("passes a wrapper that names an entry only in a comment, and one of another command", () => {
      expect(
        judged([
          caller(NO_LIMITS, `/* ${SLUG_BODY} */ SELECT 1`),
          caller(
            NO_LIMITS,
            SLUG_BODY.replace("agent_read_example", "agent_read_example_two"),
          ),
        ]),
      ).toEqual([]);
    });
  });

  it("refuses a snapshot that lacks the readers or the views, and does not take it for none", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "al2898-gate-"));

    try {
      const psqlBin = path.join(folder, "psql");

      const gate = (snapshot: Record<string, readonly []>) => () => {
        writeFileSync(
          psqlBin,
          `#!/bin/sh\ncat <<'END'\n${JSON.stringify(snapshot)}\nEND\n`,
          { mode: 0o755 },
        );

        return runTenantRlsCatalogGate({
          databaseUrl: "postgresql://nobody@127.0.0.1:1/none",
          psqlBin,
          appliedThrough: undefined,
          authenticatedDefiners: undefined,
        });
      };

      const required = (() => {
        try {
          gate({})();
        } catch (error) {
          return (
            /has no (.+) lists$/.exec(String(error))?.[1]?.split(", ") ?? []
          );
        }

        return [];
      })();

      const without = (missing: string) =>
        gate(
          Object.fromEntries(
            [
              ...required,
              "agent_token_readers",
              "agent_token_relations",
            ].flatMap((name) =>
              name === missing ? [] : [[name, []] as const],
            ),
          ),
        );

      expect(without("none")).not.toThrow();
      expect(without("agent_token_readers")).toThrow("has no");
      expect(without("agent_token_relations")).toThrow("has no");
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});
