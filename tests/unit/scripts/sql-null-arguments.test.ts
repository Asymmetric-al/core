import { describe, expect, it } from "vitest";

import { sqlArgumentRules } from "../../../scripts/db/sql-argument-rules.mts";
import type { SqlArgumentRules } from "../../../scripts/db/sql-null-arguments.mts";
import { acceptSqlNullArguments } from "../../../scripts/db/sql-null-arguments.mts";

const outside = `    Tables: {
      donors: {
        Row: { id: string; note: string | null; tenant_id: string };
        Insert: { id: string; tenant_id: string };
        Update: { id?: string };
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };`;

const after = `    Enums: { donor_kind: "person" | "household" };
    CompositeTypes: { [_ in never]: never };
  };
};

export const Constants = {
  public: { Enums: { donor_kind: ["person", "household"] } },
} as const;
`;

const generated = (functions: string) => `export type Database = {
  public: {
${outside}
    Functions: {
${functions}
    };
${after}`;

const emptyFunctions = "    Functions: {\n\n    };";

const noRules: SqlArgumentRules = {
  tenantIds: {
    reason: "A tenant id keeps its type.",
    suffix: "_tenant_id",
    otherNames: [],
  },
  tenantArgumentsAcceptingNull: [],
  bigintArgumentsAcceptingDecimalText: [],
};

const sweeps: SqlArgumentRules = {
  ...noRules,
  tenantIds: {
    ...noRules.tenantIds,
    otherNames: [{ name: "p_tenant", reason: "Its tenant id is p_tenant." }],
  },
  tenantArgumentsAcceptingNull: [
    {
      function: "claim_sweeps",
      argument: "p_disposable_tenant_id",
      nullTenant: "intended",
      meaning: "A null tenant claims sweeps in every organization.",
    },
  ],
};

const tenantFunctions = `      claim_sweeps: {
        Args: { p_disposable_tenant_id: string; p_limit: number };
        Returns: string[];
      };
      donor_count: {
        Args: {
          p_disposable_tenant_id: string;
          p_expected_tenant_id: string;
          p_tenant: string;
          p_tenant_id: string;
          p_tenant_admin: boolean;
        };
        Returns: number;
      };`;

describe("the generator's SQL NULL transform of function arguments", () => {
  it("adds null to a plain argument and to an optional argument, keeping the optional mark", () => {
    expect(
      acceptSqlNullArguments(
        generated(`      add_note: {
        Args: { p_body: string; p_labels: string[]; p_limit?: number; p_payload: Json };
        Returns: string;
      };`),
        noRules,
      ),
    ).toBe(
      generated(`      add_note: {
        Args: { p_body: string | null; p_labels: string[] | null; p_limit?: number | null; p_payload: Json | null };
        Returns: string;
      };`),
    );
  });

  it("keeps every tenant id of a function that is not listed non-null, because non-null is the default and an unlisted function needs no entry", () => {
    expect(acceptSqlNullArguments(generated(tenantFunctions), sweeps))
      .toContain(`      donor_count: {
        Args: {
          p_disposable_tenant_id: string;
          p_expected_tenant_id: string;
          p_tenant: string;
          p_tenant_id: string;
          p_tenant_admin: boolean | null;
        };`);
  });

  it("accepts null for the listed tenant id of a listed function only", () => {
    expect(acceptSqlNullArguments(generated(tenantFunctions), sweeps))
      .toContain(`      claim_sweeps: {
        Args: { p_disposable_tenant_id: string | null; p_limit: number | null };`);
  });

  it("accepts decimal text and null for the two bigint arguments the committed rules list", () => {
    const rules: SqlArgumentRules = {
      ...noRules,
      bigintArgumentsAcceptingDecimalText:
        sqlArgumentRules.bigintArgumentsAcceptingDecimalText,
    };

    expect(
      acceptSqlNullArguments(
        generated(`      record_website_recheck: {
        Args: { p_control: boolean; p_generation: number; p_observed_at: string };
        Returns: boolean;
      };
      website_recheck_page: {
        Args: { p_after: number };
        Returns: { generation: string; host: string }[];
      };`),
        rules,
      ),
    ).toBe(
      generated(`      record_website_recheck: {
        Args: { p_control: boolean | null; p_generation: number | string | null; p_observed_at: string | null };
        Returns: boolean;
      };
      website_recheck_page: {
        Args: { p_after: number | string | null };
        Returns: { generation: string; host: string }[];
      };`),
    );
  });

  it("leaves an argument-free function, the returns and everything outside Functions as the CLI wrote them", () => {
    const source = generated(`      admin_run_summaries: {
        Args: Record<PropertyKey, never>;
        Returns: { attempts: number; state: string }[];
      };
      worker_count: { Args: never; Returns: number };`);

    expect(acceptSqlNullArguments(source, noRules)).toBe(source);
  });

  it("adds null in every overload of an overloaded function", () => {
    expect(
      acceptSqlNullArguments(
        generated(`      relink_donor:
        | { Args: { p_donor_id: string; p_tenant_id: string }; Returns: Json }
        | {
            Args: { p_donor_id: string; p_reason: string; p_tenant_id: string };
            Returns: Json;
          };`),
        noRules,
      ),
    ).toBe(
      generated(`      relink_donor:
        | { Args: { p_donor_id: string | null; p_tenant_id: string }; Returns: Json }
        | {
            Args: { p_donor_id: string | null; p_reason: string | null; p_tenant_id: string };
            Returns: Json;
          };`),
    );
  });

  it("keeps the meaning of an argument written as a function or conditional type by parenthesizing it", () => {
    expect(
      acceptSqlNullArguments(
        generated(
          `      odd: { Args: { p_a: () => string; p_b: string extends number ? 1 : 2 }; Returns: null };`,
        ),
        noRules,
      ),
    ).toBe(
      generated(
        `      odd: { Args: { p_a: (() => string) | null; p_b: (string extends number ? 1 : 2) | null }; Returns: null };`,
      ),
    );
  });

  it.each([
    [
      "a listed function the CLI output does not have",
      {
        ...sweeps,
        tenantArgumentsAcceptingNull: [
          {
            function: "claim_purges",
            argument: "p_disposable_tenant_id",
            nullTenant: "intended",
            meaning: "Gone.",
          },
        ],
      },
      "claim_purges is listed to accept a null tenant, but the generated types have no such SQL function",
    ],
    [
      "a listed argument its function does not have",
      {
        ...sweeps,
        tenantArgumentsAcceptingNull: [
          {
            function: "claim_sweeps",
            argument: "p_tenant_id",
            nullTenant: "intended",
            meaning: "Renamed.",
          },
        ],
      },
      "claim_sweeps has no argument p_tenant_id, which is listed to accept a null tenant",
    ],
    [
      "a listed null tenant that is not a tenant id",
      {
        ...sweeps,
        tenantArgumentsAcceptingNull: [
          {
            function: "claim_sweeps",
            argument: "p_limit",
            nullTenant: "intended",
            meaning: "Not a tenant.",
          },
        ],
      },
      "claim_sweeps.p_limit is listed to accept a null tenant, but it is not a tenant id",
    ],
    [
      "the same entry listed twice",
      {
        ...sweeps,
        tenantArgumentsAcceptingNull: [
          ...sweeps.tenantArgumentsAcceptingNull,
          ...sweeps.tenantArgumentsAcceptingNull,
        ],
      },
      "claim_sweeps.p_disposable_tenant_id is listed twice to accept a null tenant",
    ],
    [
      "a decimal-text argument that is not a number",
      {
        ...sweeps,
        bigintArgumentsAcceptingDecimalText: [
          {
            function: "donor_count",
            argument: "p_tenant_admin",
            reason: "No.",
          },
        ],
      },
      "donor_count.p_tenant_admin is listed to accept decimal text, but it is not a number",
    ],
    [
      "a decimal-text function the CLI output does not have",
      {
        ...sweeps,
        bigintArgumentsAcceptingDecimalText: [
          {
            function: "website_recheck_page",
            argument: "p_after",
            reason: "Gone.",
          },
        ],
      },
      "website_recheck_page is listed to accept decimal text, but the generated types have no such SQL function",
    ],
    [
      "a tenant id name no argument has",
      {
        ...sweeps,
        tenantIds: {
          ...sweeps.tenantIds,
          otherNames: [{ name: "target_tenant", reason: "Gone." }],
        },
      },
      "No SQL function has the argument target_tenant, which is listed as a tenant id",
    ],
  ] satisfies [string, SqlArgumentRules, string][])(
    "refuses %s",
    (_, rules, message) => {
      expect(() =>
        acceptSqlNullArguments(generated(tenantFunctions), rules),
      ).toThrow(message);
    },
  );

  it("changes nothing when applied a second time, so applying it to its own output is safe", () => {
    const once = acceptSqlNullArguments(generated(tenantFunctions), sweeps);

    expect(once).not.toBe(generated(tenantFunctions));
    expect(acceptSqlNullArguments(once, sweeps)).toBe(once);
  });

  it.each([
    [
      "a function typed as something other than an object type",
      `      odd_alias: OtherFunction;`,
      "SQL function odd_alias is typed OtherFunction, which is not an object type",
    ],
    [
      "an overload that is not an object type",
      `      relink_donor:
        | { Args: { p_donor_id: string }; Returns: Json }
        | OtherOverload;`,
      "SQL function relink_donor has a variant typed OtherOverload, which is not an object type",
    ],
    [
      "a variant without Args",
      `      no_args: { Returns: Json };`,
      "SQL function no_args has a variant without Args",
    ],
    [
      "Args that are not an object type",
      `      odd_args: { Args: string; Returns: Json };`,
      "SQL function odd_args has Args typed string, which is not an object type",
    ],
    [
      "Args written as another empty record than the CLI writes",
      `      odd_empty: { Args: Record<string, never>; Returns: Json };`,
      "SQL function odd_empty has Args typed Record<string, never>, which is not an object type",
    ],
    [
      "an argument that is an index signature",
      `      odd_index: { Args: { [key: string]: string }; Returns: Json };`,
      "SQL function odd_index has an argument that is not a typed property: [key: string]: string",
    ],
    [
      "an argument without a type",
      `      odd_untyped: { Args: { p_a; p_b: string }; Returns: Json };`,
      "SQL function odd_untyped has an argument that is not a typed property: p_a",
    ],
    [
      "a Functions member that is an index signature",
      `      [name: string]: { Args: { p_a: string }; Returns: Json };`,
      "Database.public.Functions has a member that is not a typed property: [name: string]",
    ],
    [
      "a Functions member without a type",
      `      odd_function;`,
      "Database.public.Functions has a member that is not a typed property: odd_function",
    ],
  ])(
    "refuses %s, naming the function and the shape",
    (_, functions, message) => {
      expect(() =>
        acceptSqlNullArguments(generated(functions), noRules),
      ).toThrow(message);
    },
  );

  it("refuses a Functions entry that is not an object type and a schema without Functions", () => {
    const typed = generated("").replace(
      emptyFunctions,
      "    Functions: PublicFunctions;",
    );

    const missing = generated("").replace(`${emptyFunctions}\n`, "");

    expect(typed).toContain("Functions: PublicFunctions;");
    expect(missing).not.toContain("Functions");
    expect(() => acceptSqlNullArguments(typed, noRules)).toThrow(
      "Database.public.Functions is typed PublicFunctions, which is not an object type",
    );
    expect(() => acceptSqlNullArguments(missing, noRules)).toThrow(
      "The generated types have no Database.public.Functions",
    );
  });

  it("leaves a schema whose Functions the CLI writes as an empty mapped type as it is", () => {
    const empty = generated("").replace(
      emptyFunctions,
      "    Functions: { [_ in never]: never };",
    );

    expect(empty).toContain("Functions: { [_ in never]: never };");
    expect(acceptSqlNullArguments(empty, noRules)).toBe(empty);
  });

  it("leaves a schema whose Functions the CLI writes as an empty mapped type across three lines, as oxfmt keeps it, as it is", () => {
    const empty = generated("").replace(
      emptyFunctions,
      "    Functions: {\n      [_ in never]: never;\n    };",
    );

    expect(empty).toContain("Functions: {\n      [_ in never]: never;\n    };");
    expect(acceptSqlNullArguments(empty, noRules)).toBe(empty);
  });

  it.each([['{ [K in "a"]: never }'], ["{ [_ in never]: string }"]])(
    "refuses a Functions entry typed as another mapped type, %s",
    (mapped) => {
      const typed = generated("").replace(
        emptyFunctions,
        `    Functions: ${mapped};`,
      );

      expect(typed).toContain(`Functions: ${mapped};`);
      expect(() => acceptSqlNullArguments(typed, noRules)).toThrow(
        `Database.public.Functions is typed ${mapped}, which is not an object type`,
      );
    },
  );

  it("refuses types without a Database.public schema", () => {
    expect(() =>
      acceptSqlNullArguments("export type Other = {};", noRules),
    ).toThrow("The generated types have no Database.public schema");
  });
});
