/**
 * #2303 criteria 4, 5 and 9 (spec r1, issue comment 6392009852; approved in
 * 6392018376): CAPABILITY_REGISTRY, CAPABILITY_BUNDLES, ROLE_DEFAULT_BUNDLES,
 * UNSPECIALIZED_ASSIGNMENT_BUNDLES and NAMED_SUBJECTS are deep-frozen at module
 * load. The two private maps are checked from source (OQ3). Owned by
 * Acceptance. Implementers must not edit this file to satisfy their PR.
 *
 * Amended by AL-2675 (WP2a): the tables gain plan 5.4's capabilities, one
 * bundle per staff sub-role and the tenant administrator's bundle, and lose
 * `platform_admin`; ROWS_SHA pins the new rows and the truncation case uses
 * `tenant_admin`.
 */
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { isString, isObject } from "../../helpers/workflow-values";
import { createHash } from "node:crypto";

import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import * as H from "../issue-492/harness";

const ROWS_SHA =
  "b98bd0450be94328c817ac30e840b3ed7205825248c15f0f1e82b506bad61591";

const UNIT = "tests/unit/auth/capabilities/effective-capabilities.test.ts";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const file = (m: string) => `${H.CAP_DIR}/${m}.ts`;

/** Table -> [module, the `as const satisfies` type text kept inside the call, if any]. */
const FIVE = {
  CAPABILITY_REGISTRY: ["registry", "Record<string, CapabilityMeta>"],
  CAPABILITY_BUNDLES: ["bundles", "Record<string, readonly Capability[]>"],
  ROLE_DEFAULT_BUNDLES: ["bundles"],
  UNSPECIALIZED_ASSIGNMENT_BUNDLES: ["effective-capabilities"],
  NAMED_SUBJECTS: ["effective-capabilities"],
} satisfies Record<string, [string, string?]>;

const EXPORTED = [
  "CAPABILITY_REGISTRY",
  "CAPABILITY_BUNDLES",
  "ROLE_DEFAULT_BUNDLES",
];

/** Paths of every object or array node under `value` that is not frozen. */
function unfrozen(
  value: unknown,
  path: string,
  seen = new Set<object>(),
): string[] {
  if (!isObject(value) || seen.has(value)) {
    return [];
  }

  seen.add(value);

  const own = Reflect.ownKeys(value).flatMap((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    const child: unknown =
      descriptor?.get === undefined
        ? descriptor?.value
        : descriptor.get.call(value);

    return unfrozen(child, `${path}.${String(key)}`, seen);
  });

  return Object.isFrozen(value) ? own : [path, ...own];
}

function table(value: unknown) {
  if (!isRecord(value)) {
    throw new Error("Missing capability table");
  }

  return value;
}

function list(value: unknown) {
  if (!Array.isArray(value) || !value.every(isString)) {
    throw new Error("Missing capability list");
  }

  return value;
}

type Tables = {
  REG: ReturnType<typeof table>;
  B: ReturnType<typeof table>;
  RDB: ReturnType<typeof table>;
  resolve: Awaited<ReturnType<typeof H.loadResolver>>;
};

/** A fresh module graph, so a write that succeeds cannot leak into another case. */
async function fresh(): Promise<Tables> {
  vi.resetModules();
  const registry = await H.loadRegistry();
  const bundles = await H.loadBundles();
  const resolve = await H.loadResolver();

  return {
    REG: table(registry.CAPABILITY_REGISTRY),
    B: table(bundles.CAPABILITY_BUNDLES),
    RDB: table(bundles.ROLE_DEFAULT_BUNDLES),
    resolve,
  };
}

/** Every default subject plus the private unspecialized-staff row. */
const PROBES: [string, object][] = [
  ...H.SUBJECTS.map((s): [string, object] => [s, H.sourceFor(s)]),
  ["staff, no subrole", H.assignment("staff", null)],
];

const WANT = Object.fromEntries([
  ...H.SUBJECTS.map((s): [string, string[]] => [s, H.expected(s)]),
  ["staff, no subrole", H.sorted(H.members(H.BUNDLES, "donor_care"))],
]);

function resolutions(resolve: Tables["resolve"]) {
  return Object.fromEntries(
    PROBES.map(([label, source]) => {
      try {
        return [label, resolve(H.ctx(source))];
      } catch (error) {
        return [
          label,
          isObject(error) && "code" in error ? error.code : undefined,
        ];
      }
    }),
  );
}

/** Initializer of the top-level `const name` in `module`, and that file's imports. */
function declaration(module: string, name: string) {
  const sf = ts.createSourceFile(
    file(module),
    H.read(file(module)),
    ts.ScriptTarget.Latest,
    true,
  );

  const init = sf.statements
    .filter(ts.isVariableStatement)
    .flatMap((s) => [...s.declarationList.declarations])
    .find((d) => ts.isIdentifier(d.name) && d.name.text === name)?.initializer;

  const fromFreeze = sf.statements
    .filter(ts.isImportDeclaration)
    .filter(
      (d) =>
        ts.isStringLiteral(d.moduleSpecifier) &&
        d.moduleSpecifier.text === "./freeze",
    )
    .flatMap((d) => {
      const b = d.importClause?.namedBindings;

      return b && ts.isNamedImports(b)
        ? b.elements.map((e) => e.name.text)
        : [];
    });

  return { sf, init, fromFreeze };
}

describe("#2303 criterion 4: all five tables are wrapped by deepFreeze at declaration", () => {
  it("criterion 4: freeze.ts deepFreeze freezes plain objects and arrays at every depth over Reflect.ownKeys and returns the same reference", async () => {
    const { deepFreeze } = await H.loadFreeze();
    const key = Symbol("hidden");
    const value = { a: [{ b: [1, { c: { d: "x" } }] }], [key]: { e: [[]] } };
    expect(deepFreeze(value)).toBe(value);
    expect(unfrozen(value, "value")).toEqual([]);
    const done = Object.freeze({ f: 1 });
    expect(deepFreeze(done)).toBe(done);
  });

  it.each(Object.entries(FIVE))(
    "criterion 4 and 9: the %s initializer is a deepFreeze( call imported from ./freeze",
    (name, [module, satisfied]) => {
      const { sf, init, fromFreeze } = declaration(module, name);
      expect(init, `${name} in ${file(module)}`).toBeDefined();
      expect(fromFreeze, `${file(module)} imports deepFreeze`).toContain(
        "deepFreeze",
      );
      const call = init && ts.isCallExpression(init) ? init : undefined;
      expect(call?.expression.getText(sf), `${name} initializer`).toBe(
        "deepFreeze",
      );
      expect(call?.arguments).toHaveLength(1);

      if (!satisfied || !call) {
        return;
      }

      const arg = call.arguments[0];

      if (arg === undefined) {
        throw new TypeError("Missing arg");
      }

      expect(ts.isSatisfiesExpression(arg), "as const satisfies kept").toBe(
        true,
      );

      if (!ts.isSatisfiesExpression(arg)) {
        return;
      }

      expect(arg.type.getText(sf)).toBe(satisfied);
      expect(
        ts.isAsExpression(arg.expression) && arg.expression.type.getText(sf),
      ).toBe("const");
    },
  );

  describe.each(H.COMPILERS)("under %s", (_compiler, typecheck) => {
    it("criterion 4: the capability files compile clean and Capability, BundleKey and GrantSubjectKey are unchanged", () => {
      const union = (xs: string[]) =>
        xs.map((x) => JSON.stringify(x)).join(" | ");

      const probe = [
        'import type { Capability } from "./registry";',
        'import type { BundleKey, GrantSubjectKey } from "./bundles";',
        "type Eq<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;",
        `export const c: Eq<Capability, ${union(H.ALL)}> = true;`,
        `export const b: Eq<BundleKey, ${union(Object.keys(H.BUNDLES))}> = true;`,
        `export const s: Eq<GrantSubjectKey, ${union(H.SUBJECTS)}> = true;`,
      ].join("\n");

      const diags = typecheck({ "acc2303-types.ts": probe });
      expect(diags.filter(H.inCapDir)).toEqual([]);
    });
  });
});

describe("#2303 criterion 5: freezing changes no output", () => {
  it("criterion 5: every ROLE_DEFAULT_BUNDLES subject resolves as on develop and capabilityRegistryRows() is byte-identical to develop (D-18, AL-2678 WP5 rest, D-16 ruling on Add Partner item 10: the missionary's partners.add in the bundle missionary_partners makes 29 capabilities and 75 grants; AL-2681, the Eve human commands: eve.manage in tenant_administration makes 30 and 76; D-18, AL-2910 under ADR-0241:24, `tenantAdministrator` grants zero read or write access to Eve governance state: eve.manage leaves tenant_administration and no bundle holds it, which makes 30 and 75; D-18, AL-2681 under ADR-0001, Twenty CRM is retired: contributions.retry_crm_post leaves the registry and finance_staff, which makes 29 and 73; AL-1041: accounting.view and accounting.manage_setup in staff_finance and tenant_administration, which makes 31 and 77; AL-1052: accounting.confirm_policy in the same two, which makes 32 and 79; AL-2147: workspace_guide.manage in tenant_administration, which makes 33 and 80; AL-1134: field_accounts.view in staff_finance and tenant_administration, which makes 34 and 82; AL-2548: the seven Data Tools keys, held by no bundle, which makes 41 and 82; AL-1136: field_accounts.view_assignments and field_accounts.manage_assignments in staff_finance and tenant_administration, which makes 43 and 86; AL-2145: workspace_resources.manage in tenant_administration, which makes 44 and 87; AL-3702: accounting.adjust_closed_periods in staff_finance and tenant_administration and accounting.open_closed_periods in tenant_administration, which makes 46 and 90; AL-1063: accounting.release in staff_finance and tenant_administration, which makes 47 and 92; AL-1137: field_accounts.manage_people in staff_finance and field_accounts.view_own in the missionary's new bundle missionary_support, which makes 49 and 94; AL-2983 adds refund and posted-gift correction approval to staff_finance, which makes 49 and 96; AL-1184: the five expense capabilities in staff_finance, which makes 54 and 101; AL-1161 adds the finance publication capability, making 55 and 102; AL-1806 adds system_messages.reply.manage to tenant_administration, making 56 and 103; AL-1184: expenses.submit_own in missionary_support, which makes 57 and 104; AL-1192: expenses.review now says what a reviewer decides, which changes neither count; AL-1212: expenses.reimburse in staff_finance, which makes 58 and 105; AL-1148 and AL-1150 add three finance rights, making 61 and 108; AL-1217 and AL-1218 add records and preparation, making 63 and 111; AL-1221 and AL-1222 add rehearsal and corrections, making 65 and 113)", async () => {
    const { ROLE_DEFAULT_BUNDLES } = await H.loadBundles();
    expect(H.sorted(Object.keys(ROLE_DEFAULT_BUNDLES))).toEqual(
      H.sorted(H.SUBJECTS),
    );

    for (const s of H.SUBJECTS) {
      await expect(H.resolveFor(s), s).resolves.toEqual(H.expected(s));
    }

    const { capabilityRegistryRows } = await H.loadRows();
    expect(sha256(JSON.stringify(capabilityRegistryRows()))).toBe(ROWS_SHA);
  });

  it("criterion 5: the Builder unit file carries the §2.4 freeze tests", () => {
    const unit = H.read(UNIT);

    for (const name of EXPORTED) {
      expect(unit, name).toContain(name);
    }

    expect(unit).toMatch(/Object\.isFrozen\(/);
    expect(unit).toMatch(/toThrow\(TypeError\)/);
    expect(unit).toMatch(/capabilityRegistryRows\(\)/);
  });
});

describe("#2303 criterion 9: the exported tables are deep-frozen at module load", () => {
  it.each(EXPORTED)(
    "criterion 9: a recursive walk finds every object and array node of %s frozen",
    async (name) => {
      const t = await fresh();

      const exported = {
        CAPABILITY_REGISTRY: t.REG,
        CAPABILITY_BUNDLES: t.B,
        ROLE_DEFAULT_BUNDLES: t.RDB,
      }[name];

      expect(Object.keys(exported ?? {}).length).toBeGreaterThan(0);
      expect(unfrozen(exported, name)).toEqual([]);
    },
  );

  const MUTATIONS: [string, (t: Tables) => void][] = [
    [
      "write a nested registry field",
      (t) => {
        table(t.REG["contributions.view_detail"]).label = "x";
      },
    ],
    [
      "add a registry key",
      (t) => {
        t.REG["admin.root"] = t.REG["permissions.view"];
      },
    ],
    [
      "delete a registry key",
      (t) => {
        delete t.REG["permissions.view"];
      },
    ],
    [
      "push a capability into a bundle",
      (t) => {
        list(t.B.donor_care).push(H.APPROVE);
      },
    ],
    [
      "overwrite a bundle element",
      (t) => {
        list(t.B.staff_base)[0] = H.APPROVE;
      },
    ],
    [
      "add a bundle",
      (t) => {
        t.B.root = [H.APPROVE];
      },
    ],
    [
      "reassign a subject's bundles",
      (t) => {
        t.RDB["member:donor"] = ["contribution_admin"];
      },
    ],
    [
      "push a bundle into a subject",
      (t) => {
        list(t.RDB["member:missionary"]).push("contribution_admin");
      },
    ],
    [
      "delete a subject",
      (t) => {
        delete t.RDB.tenant_admin;
      },
    ],
    [
      "truncate a subject's bundles",
      (t) => {
        list(t.RDB.tenant_admin).length = 0;
      },
    ],
  ];

  it.each(MUTATIONS)(
    "criterion 9: a strict-mode attempt to %s throws TypeError and leaves tables and resolution unchanged",
    async (_label, mutate) => {
      const strict = (function strictMode(this: unknown) {
        return this === undefined;
      })();

      expect(strict, "test code runs in strict mode").toBe(true);
      const t = await fresh();
      const before = JSON.stringify([t.REG, t.B, t.RDB]);
      expect(() => mutate(t)).toThrow(TypeError);
      expect(JSON.stringify([t.REG, t.B, t.RDB])).toBe(before);
      expect(resolutions(t.resolve)).toEqual(WANT);
    },
  );
});
