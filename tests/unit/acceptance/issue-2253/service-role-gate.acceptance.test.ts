/**
 * #2253 service-role client gate, addendum 1 §6 criteria 8-11 (replacing r1
 * §6 8-10). Black-box: each case runs the gate CLI in a throwaway repo that
 * holds a copy of the gate, an allowlist and fixture files; the real-tree cases
 * run it on this checkout. Owned by Acceptance.
 */
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ALLOWLIST,
  FACTORY,
  GATE,
  KEY_RE,
  KINDS,
  allowlist,
  gate,
  names,
  read,
  removeTempDirs,
  tempRepo,
} from "./harness";
import type { Entry } from "./harness";
import {
  CEILING,
  runServiceRoleClientGate,
} from "../../../../scripts/verify/service-role-client-gate.mjs";

afterAll(removeTempDirs);

const K = "SUPABASE_SERVICE_ROLE_KEY";
const OP = 'import { withPlatformOperation } from "../shared/with-operation";';

const call = (n: number, fn = "getAdminClient") =>
  `import { ${fn} } from "${FACTORY}";\n${`${fn}();\n`.repeat(n)}`;

/** Each fixture is an unlisted file; [file, kind, text, site lines, non-site lines]. */
const SITES: [string, string, string, number[], number[]][] = [
  ["apps/web/lib/direct.ts", "admin_client", call(1), [2], []],
  [
    "packages/fx/aliased.ts",
    "admin_client",
    `import { createAdminClient as mk } from "${FACTORY}";\nmk();`,
    [2],
    [],
  ],
  [
    "packages/fx/namespace.tsx",
    "admin_client",
    `import * as a from "${FACTORY}";\na.getAdminClient();\na["createAdminClient"]();`,
    [2, 3],
    [],
  ],
  [
    "packages/fx/dynamic.ts",
    "admin_client",
    `export async function x() {\n  const { getAdminClient: g } = await import("${FACTORY}");\n  return g();\n}`,
    [3],
    [],
  ],
  [
    "scripts/fx/required.cjs",
    "admin_client",
    `const { createAdminClient } = require("${FACTORY}");\ncreateAdminClient();`,
    [2],
    [],
  ],
  [
    "packages/database/fx/relative.ts",
    "admin_client",
    'import { getAdminClient } from "../supabase/admin";\ngetAdminClient();',
    [2],
    [],
  ],
  [
    "tooling/fx/escape.ts",
    "admin_client",
    `import { getAdminClient } from "${FACTORY}";\nexport const f = getAdminClient;\ntype T = ReturnType<typeof getAdminClient>;`,
    [2],
    [3],
  ],
  [
    "scripts/fx/keys.mjs",
    "service_role_key",
    [
      `process.env.${K};`,
      `env["${K}"];`,
      `const o = { ${K}: 1 };`,
      `required("${K}");`,
      `const n = ["A", "${K}"];`,
      `const r = /${K}=/;`,
      `const t = \`\${x}${K}\`;`,
      `// ${K}`,
      "serverEnv.SERVICE_ROLE_KEY;",
      `process.env.${K}_FILE; X_${K}; DOCUMENT_CUTOVER_SUPABASE_READ_KEY;`,
    ].join("\n"),
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    [10],
  ],
  [
    "packages/api/src/workflows/functions/fx.ts",
    "workflow_admin_wrapper",
    [
      'import { requireWorkflowAdminClient, requireWorkflowAdminClient as rw } from "../admin-client";',
      'import * as wa from "../admin-client";',
      'requireWorkflowAdminClient("a");',
      'rw("b");',
      'wa.requireWorkflowAdminClient("c");',
      "export const leak = requireWorkflowAdminClient;",
    ].join("\n"),
    [3, 4, 5, 6],
    [],
  ],
  [
    "packages/api/src/admin/fx.ts",
    "operation_admin_context",
    [
      OP,
      "export const a = withPlatformOperation(async ({ supabaseAdmin }) => supabaseAdmin);",
      "export const b = withPlatformOperation(async ({ supabaseAdmin: db }) => db);",
      "export const c = withPlatformOperation(async (ctx) => ctx.supabaseAdmin);",
      "export const d = withPlatformOperation(async ({ auth, ...rest }) => rest);",
      "export const e = withPlatformOperation(async (ctx) => other(ctx));",
      "export const f = withPlatformOperation(handler);",
      "export const g = withPlatformOperation(async ({ auth, request }) => auth);",
      "export const h = withPlatformOperation;",
      'export const i = withPlatformOperation(async (ctx) => ctx["supabaseAdmin"]);',
    ].join("\n"),
    [2, 3, 4, 5, 6, 7, 8, 9, 10],
    [],
  ],
  [
    "packages/api/src/identity/guard.ts",
    "admin_client",
    `${call(1)}process.env.${K};`,
    [2],
    [],
  ],
  [
    "packages/api/src/identity/guard.ts",
    "service_role_key",
    `${call(1)}process.env.${K};`,
    [3],
    [],
  ],
];

/** Files that are never sites (exempt paths, tests, build output), plus listed shrinks. */
const CLEAN = {
  "packages/database/supabase/admin.ts": `export function getAdminClient() { return process.env.${K}; }`,
  "packages/api/src/workflows/admin-client.ts": `${call(1)}export function requireWorkflowAdminClient() {}`,
  "packages/api/src/shared/with-operation.ts": `${call(1)}export function withPlatformOperation(h) { return h; }`,
  "packages/api/src/health/db.ts": call(1),
  "packages/database/scripts/seed-demo-users.ts": `process.env.${K};\nprocess.env.${K};`,
  "scripts/verify-money-units.ts": `process.env.${K};`,
  "packages/api/src/workflows/functions/inbound-email-processing.ts":
    'import { requireWorkflowAdminClient } from "../admin-client";\nrequireWorkflowAdminClient("x");',
  "packages/api/src/eve/launch-readiness/route.ts": `${OP.replace("../", "../../")}\nexport const a = withPlatformOperation(async ({ supabaseAdmin }) => supabaseAdmin);`,
  "packages/api/src/admin/fx-neg.ts": `${OP.replaceAll("withPlatformOperation", "withOperation")}\nexport const g = withOperation(async ({ auth, request }) => auth);\nfunction getAdminClient() {}\ngetAdminClient();\nimport type { AdminSupabaseClient } from "${FACTORY}";`,
  ...Object.fromEntries(
    [
      "packages/fx/a.test.ts",
      "packages/fx/b.spec.tsx",
      "packages/fx/__tests__/c.ts",
      "apps/web/e2e/d.ts",
      "packages/fx/types.d.ts",
      "packages/fx/dist/e.js",
      "apps/web/.next/f.js",
      "packages/fx/node_modules/g.ts",
    ].map((f) => [f, `${call(1)}process.env.${K};`]),
  ),
} satisfies Record<string, string>;

const e = (file: string, kind: string, count: number, reason?: string): Entry =>
  reason === undefined ? { file, kind, count } : { file, kind, count, reason };

const CLEAN_LIST: Entry[] = [
  e("packages/api/src/workflows/admin-client.ts", "admin_client", 1),
  e("packages/api/src/shared/with-operation.ts", "admin_client", 1),
  e("packages/api/src/health/db.ts", "admin_client", 1),
  e("packages/database/scripts/seed-demo-users.ts", "service_role_key", 2),
  e("scripts/verify-money-units.ts", "service_role_key", 1),
  e(
    "packages/api/src/workflows/functions/inbound-email-processing.ts",
    "workflow_admin_wrapper",
    1,
  ),
  e(
    "packages/api/src/eve/launch-readiness/route.ts",
    "operation_admin_context",
    1,
  ),
];

const POSTS = "packages/api/src/health/db.ts";

const posts = (calls: number, entries: Entry[]) =>
  gate({ ...CLEAN, [POSTS]: calls ? call(calls) : "export {};" }, [
    ...CLEAN_LIST.filter((x) => x.file !== POSTS),
    ...entries,
  ]);

describe("#2253 service-role gate on fixtures (8, 9, 10)", () => {
  it("9: exempt paths, tests, build output, definitions, non-sites and shrunk entries of every kind pass (AL-2681 part C-2b: stripe-event-processing left the ceiling, so the workflow wrapper entry is inbound-email-processing at its ceiling of one) (D-18, AL-2910 ruling D-16: the identity directory is no longer exempt, so its fixture moved to the sites of 8, 10) (D-18, AL-2677 WP4b PR 9: the GraphQL handler left the ceiling with the endpoint, so the file holding two sites at its ceiling of two is the contribution-batches route) (D-18, AL-2681: the contribution operations route left the ceiling when its single actions moved to the caller's session, so the one-site operation entry is the launch-readiness route) (AL-2681: the contribution-batches route moved to the caller's session and left the ceiling, and the receipt-files staff route came down to one site, so the file holding two sites at its ceiling of two is the demo-user seed script)", () => {
    const r = gate(CLEAN, CLEAN_LIST);
    expect(r.status, r.out).toBe(0);
  });

  it("reports an empty failures list and ok for a clean scan through the API used by the checkout command", () => {
    const root = tempRepo([], { ...CLEAN, [ALLOWLIST]: allowlist(CLEAN_LIST) });
    const result = runServiceRoleClientGate({ root });
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("8, 10: every binding form, value escape, key spelling and handler shape is a site, named with kind and :line (D-18, AL-2910 ruling D-16: an identity-module file is a site of each kind it holds, no longer exempt)", () => {
    const r = gate(
      { ...CLEAN, ...Object.fromEntries(SITES.map(([f, , t]) => [f, t])) },
      CLEAN_LIST,
    );

    expect(r.status).not.toBe(0);

    for (const [file, kind, , lines, not] of SITES) {
      for (const n of lines) {
        expect(
          names(r.out, file, kind, [n]),
          `${file}:${n} ${kind}\n${r.out}`,
        ).toBe(true);
      }

      for (const n of not) {
        expect(
          names(r.out, file, kind, [n]),
          `${file}:${n} is not a site`,
        ).toBe(false);
      }
    }

    expect(r.out).not.toMatch(
      /fx-neg|a\.test|b\.spec|__tests__|e2e\/d|types\.d|dist\/e|\.next\/f|node_modules\/g/,
    );
  });

  it("8: re-exporting the factory, requireWorkflowAdminClient or withPlatformOperation fails even when allowlisted", () => {
    const fx: [string, string, string][] = [
      [
        "packages/api/src/donate/guest/intake-route.ts",
        "admin_client",
        `export { getAdminClient } from "${FACTORY}";\n${call(1, "createAdminClient")}`,
      ],
      [
        "packages/api/src/workflows/functions/money-schedule.ts",
        "workflow_admin_wrapper",
        'export { requireWorkflowAdminClient } from "../admin-client";\nimport { requireWorkflowAdminClient } from "../admin-client";\nrequireWorkflowAdminClient("x");',
      ],
      [
        "packages/api/src/admin/fund-directory.ts",
        "operation_admin_context",
        `export { withPlatformOperation as w } from "../shared/with-operation";\n${OP}\nexport const a = withPlatformOperation(async ({ supabaseAdmin }) => supabaseAdmin);`,
      ],
    ];

    const r = gate(
      { ...CLEAN, ...Object.fromEntries(fx.map(([f, , t]) => [f, t])) },
      [...CLEAN_LIST, ...fx.map(([f, k]) => e(f, k, 1))],
    );

    expect(r.status).not.toBe(0);

    for (const [file] of fx) {
      expect(
        r.out.split("\n").some((l) => l.includes(file) && /:1(?!\d)/.test(l)),
        `${file}:1 re-export\n${r.out}`,
      ).toBe(true);
    }
  });

  it.each<[string, number, Entry[], number[]]>([
    ["a count above the allowlist", 2, [e(POSTS, "admin_client", 1)], [2, 3]],
    [
      "a count above the frozen ceiling (2)",
      3,
      [e(POSTS, "admin_client", 3)],
      [],
    ],
    [
      "an allowlist count above the real count",
      1,
      [e(POSTS, "admin_client", 2)],
      [],
    ],
    [
      "an entry whose file has no site left",
      0,
      [e(POSTS, "admin_client", 1)],
      [],
    ],
    ["an empty reason", 2, [e(POSTS, "admin_client", 2, "")], []],
  ])("9: %s fails and names the entry", (_name, calls, entries, lines) => {
    const r = posts(calls, entries);
    expect(r.status, r.out).not.toBe(0);
    expect(names(r.out, POSTS, "admin_client", lines), r.out).toBe(true);
  });

  it("8: the gate never counts itself, by an exact exemption only: unlisted sites beside it, under a gate-prefixed name or in a nested copy of its name still fail", () => {
    const dir = GATE.slice(0, GATE.lastIndexOf("/"));

    const fx = [
      `${dir}/acc2253-sibling.mjs`,
      GATE.replace(/\.mjs$/, "-helper.mjs"),
      `${dir}/nested/${GATE.slice(dir.length + 1)}`,
    ];

    const r = gate(
      {
        ...CLEAN,
        ...Object.fromEntries(fx.map((f) => [f, `process.env.${K};`])),
      },
      CLEAN_LIST,
    );

    expect(r.status, r.out).not.toBe(0);

    for (const f of fx) {
      expect(names(r.out, f, "service_role_key", [1]), `${f}:1\n${r.out}`).toBe(
        true,
      );
    }
  });

  it("8 (F2): a nested tests/ directory or a .test. directory name is not exempt: unlisted admin clients there fail", () => {
    const fx = [
      "apps/admin/app/api/tests/route.ts",
      "apps/admin/app/api/example.test.com/route.ts",
    ];

    const r = gate(
      { ...CLEAN, ...Object.fromEntries(fx.map((f) => [f, call(1)])) },
      CLEAN_LIST,
    );

    expect(r.status, r.out).not.toBe(0);

    for (const f of fx) {
      expect(names(r.out, f, "admin_client", [2]), `${f}:2\n${r.out}`).toBe(
        true,
      );
    }
  });

  it("9: an allowlist entry that is not in the frozen ceiling fails (growth)", () => {
    const f = "packages/fx/new-site.ts";

    const r = gate({ ...CLEAN, [f]: call(1) }, [
      ...CLEAN_LIST,
      e(f, "admin_client", 1),
    ]);

    expect(r.status, r.out).not.toBe(0);
    expect(names(r.out, f, "admin_client"), r.out).toBe(true);
  });
});

const allowSchema = z.looseObject({
  version: z.number(),
  ruling: z.string(),
  frozen_at: z.string(),
  entries: z.array(
    z.looseObject({
      file: z.string(),
      kind: z.string(),
      count: z.number(),
      reason: z.string().optional(),
    }),
  ),
});

type Allow = z.infer<typeof allowSchema>;

const doc = () =>
  allowSchema.nullable().parse(JSON.parse(read(ALLOWLIST) || "null"));

const CEILING_TOTALS = [
  [...CEILING.values()].reduce((a, n) => a + n, 0),
  CEILING.size,
  new Set([...CEILING.keys()].map((key) => key.split(" ")[0])).size,
] as const;

const live = (d: Allow) => [
  d.entries.reduce((a, x) => a + x.count, 0),
  d.entries.length,
  new Set(d.entries.map((x) => x.file)).size,
];

const scannedTree = () =>
  spawnSync(
    "git",
    ["ls-files", "-z", "apps", "packages", "scripts", "tooling"],
    {
      encoding: "utf-8",
    },
  )
    .stdout.split("\0")
    .filter(
      (f) =>
        /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(f) &&
        !/\.d\.ts$|\.(test|spec)\./.test(path.posix.basename(f)) &&
        !/^tests\/|(^|\/)(__tests__|e2e|node_modules|\.next|dist)\//.test(f),
    )
    .filter((f) => f !== GATE && f !== "packages/database/supabase/admin.ts");

const SOURCE_SPECS = ["apps", "packages", "scripts", "tooling"].flatMap((dir) =>
  ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].map(
    (ext) => `${dir}/*.${ext}`,
  ),
);

const listedBy = (pattern: RegExp, scanned: string[]) => {
  const r = spawnSync(
    "git",
    ["grep", "-l", "-z", "-P", "-e", pattern.source, "--", ...SOURCE_SPECS],
    { encoding: "utf-8" },
  );

  expect(r.status, `git grep: ${r.stderr}`).toBe(0);
  const keep = new Set(scanned);

  return r.stdout.split("\0").filter((f) => keep.has(f));
};

const FORWARD_RE = /(?<![A-Za-z0-9_$.])visitorForwardingFetch\s*\(/g;
const FORWARD_NAME = /(?<![A-Za-z0-9_$.])visitorForwardingFetch/;

const listedOf = (kind: string) =>
  Object.fromEntries(
    (doc()?.entries ?? [])
      .filter((x) => x.kind === kind)
      .map((x) => [x.file, x.count]),
  );

describe("#2253 service-role gate on the real tree (9)", () => {
  it("9: the allowlist is the frozen v1 list, at or under the reviewed ceiling (removals pass) (D-18: AL-2671 ruling-pin-tax Q1: limits read from the gate's ceiling)", () => {
    const d = doc();
    expect(d, `${ALLOWLIST} exists and is JSON`).not.toBeNull();

    if (!d) {
      throw new Error(`Missing ${ALLOWLIST}`);
    }

    expect([d.version, d.ruling, d.frozen_at]).toEqual([
      1,
      "Samson Q4, Oct 24, 2026",
      "c541b84b",
    ]);
    const keys = d.entries.map((x) => `${x.file}\0${x.kind}`);
    expect(keys).toEqual([...new Set(keys)].sort());

    for (const x of d.entries) {
      expect(KINDS, x.file).toContain(x.kind);
      expect(Number.isInteger(x.count) && x.count > 0, x.file).toBe(true);
      expect((x.reason ?? "").trim(), `${x.file} reason`).not.toBe("");

      for (const k of ["lines", "path_ref", "follow_up"] as const) {
        expect(x, x.file).toHaveProperty(k);
      }
    }

    for (const k of KINDS) {
      const xs = d.entries.filter((x) => x.kind === k);
      const got = [xs.reduce((n, x) => n + x.count, 0), xs.length];
      const rows = [...CEILING].filter(([key]) => key.split(" ")[1] === k);
      const limit = [rows.reduce((a, [, n]) => a + n, 0), rows.length];

      const ok = got.every((n, i) => {
        const max = limit[i];

        return max !== undefined && n <= max;
      });

      expect(ok, `${k} ${got.join("/")} <= ${limit.join("/")}`).toBe(true);
    }

    const got = live(d);

    const ok = got.every((n, i) => {
      const max = CEILING_TOTALS[i];

      return max !== undefined && n <= max;
    });

    expect(ok, `${got.join("/")} <= ${CEILING_TOTALS.join("/")}`).toBe(true);
  });

  it("9 (non-vacuous): service_role_key entries equal an independent key-name count over the scanned tree, the gate itself excluded (D-18, AL-2910 ruling D-16: the identity module is counted, as the gate now scans it)", () => {
    const files = scannedTree();
    expect(files.length).toBeGreaterThan(1000);

    const counted = Object.fromEntries(
      listedBy(KEY_RE, files)
        .map(
          (f) =>
            [f, readFileSync(f, "utf-8").match(KEY_RE)?.length ?? 0] as const,
        )
        .filter(([, n]) => n > 0),
    );

    expect(listedOf("service_role_key")).toEqual(counted);
  });

  it("9 (non-vacuous): visitor_forwarding_fetch entries equal an independent count of visitorForwardingFetch calls over the scanned tree, its defining module excluded (D-18, AL-2910 ruling D-16: the forwarding fetch's callers are their own kind)", () => {
    const files = scannedTree().filter(
      (f) => f !== "packages/api/src/auth/auth-links.ts",
    );

    expect(files.length).toBeGreaterThan(1000);

    const counted = Object.fromEntries(
      listedBy(FORWARD_NAME, files)
        .map(
          (f) =>
            [
              f,
              readFileSync(f, "utf-8").match(FORWARD_RE)?.length ?? 0,
            ] as const,
        )
        .filter(([, n]) => n > 0),
    );

    expect(Object.keys(counted).length).toBeGreaterThan(0);
    expect(listedOf("visitor_forwarding_fetch")).toEqual(counted);
  });
});

describe("#2253 service-role gate (11): one full checkout scan shared by all criteria because the command fails on any gate or ceiling violation", () => {
  let result: SpawnSyncReturns<string>;

  beforeAll(() => {
    result = spawnSync("bun", ["run", "verify:service-role-clients"], {
      encoding: "utf-8",
    });
  });

  it.each([
    "11: the gate passes on this checkout without counting itself, and its scan equals the allowlist exactly (sites, files, per kind)",
    "#2308 C12: bun run verify:service-role-clients passes",
    "#2406 criterion 23: bun run verify:service-role-clients passes",
    "#2407a criterion 20: verify:service-role-clients passes",
    "#2419 C7: the service-role client gate passes",
    "#2546 guarded data path stays within the frozen service-role allowlist",
    "#2547 chunk primitive adds no service-role client",
    "#2552 operations command adds no service-role client",
    "#2677 WP4b wave 2B: the Eve allowlist passes the service-role gate",
    "#2677 WP4b wave 3: the mail hub passes the service-role gate",
  ])("%s", () => {
    expect(result.error).toBeUndefined();
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    const d = doc();

    if (!d) {
      throw new Error(`Missing ${ALLOWLIST}`);
    }

    const per = KINDS.map((k) => {
      const n = d.entries.filter((x) => x.kind === k);

      return `${n.reduce((a, x) => a + x.count, 0)} ${k}`;
    });

    const [sites, , files] = live(d);
    const scan = `${sites} sites in ${files} files (${per.join(", ")})`;
    expect(result.stdout, "the gate's scan equals the allowlist").toContain(
      scan,
    );
    expect(
      z
        .looseObject({
          scripts: z.looseObject({ "verify:service-role-clients": z.string() }),
        })
        .parse(JSON.parse(read("package.json"))).scripts[
        "verify:service-role-clients"
      ],
    ).toBe(`node ${GATE}`);
  });
});
