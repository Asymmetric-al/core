import { defineConfig } from "oxlint";
import type { DummyRuleMap, OxlintOverride, RuleCategories } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import next from "ultracite/oxlint/next";
import { scopePlaywright } from "ultracite/oxlint/playwright/js-plugins";
import react from "ultracite/oxlint/react";
import vitest from "ultracite/oxlint/vitest";

import { ownApiWorkspaces } from "./tooling/eslint-config/own-api.mjs";
import {
  tenantNavigationConfig,
  tenantNavigationScopes,
} from "./tooling/eslint-config/tenant-navigation.mjs";
import parity from "./tooling/quality/parity-rules.json" with { type: "json" };

const source = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
const typescript = "**/*.{ts,tsx,mts,cts}";

const apps = ["admin", "donor", "missionary"].map((app) => `apps/${app}`);

const e2e = [
  "tests/e2e",
  "tests/perf",
  "tests/fixtures/base-ui-compliance/specs",
].map((dir) => `${dir}/**/*.{spec,test}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}`);

const tests = ["**/tests/**", "**/__tests__/**", "**/*.{test,spec}.*"];
const framework = ["apps", "packages", "tests"];
const configName = (rule: string) => rule.replace(/^eslint\//, "");

const fullName = (rule: string) =>
  rule.includes("/") ? rule : `eslint/${rule}`;

const off = (names: Iterable<string>) =>
  Object.fromEntries(
    Array.from(names, (name): [string, "off"] => [configName(name), "off"]),
  );

type Reasoned = { reason: string; override: OxlintOverride; series?: true };

const each = (
  reason: string,
  overrides: Iterable<OxlintOverride>,
): Reasoned[] =>
  Array.from(overrides, (override) => ({ reason, override, series: true }));

const adaptationGroups: { reason: string; rules: DummyRuleMap }[] = [
  {
    reason:
      "AL-3506: these new spacing rules would reflow assertions, hooks and existing documentation without detecting a defect.",
    rules: off([
      "jsdoc/require-asterisk-prefix",
      "jsdoc/require-hyphen-before-param-description",
      "vitest/padding-around-after-each-blocks",
      "vitest/padding-around-before-all-blocks",
      "vitest/padding-around-before-each-blocks",
      "vitest/padding-around-describe-blocks",
      "vitest/padding-around-expect-groups",
    ]),
  },
  {
    reason:
      "Design 4.2: these rewrites change observable behavior without establishing a defect.",
    rules: off([
      "require-await",
      "typescript/promise-function-async",
      "no-await-in-loop",
      "require-unicode-regexp",
      "unicorn/no-array-sort",
      "unicorn/no-array-reverse",
      "unicorn/prefer-dom-node-dataset",
      "jsx-a11y/prefer-tag-over-role",
      "unicorn/prefer-number-coercion",
    ]),
  },
  {
    reason:
      "Design 4.2: these rules contradict Core's declaration, naming, comment and module conventions.",
    rules: off([
      "func-style",
      "unicorn/filename-case",
      "no-inline-comments",
      "no-warning-comments",
      "prefer-named-capture-group",
      "oxc/no-barrel-file",
      "typescript/consistent-type-definitions",
      "typescript/non-nullable-type-assertion-style",
    ]),
  },
  {
    reason:
      "Decision 6.1: the rule only demands a SAFETY comment, which the comment ban forbids, and the enabled cast rules report the other cast classes, except a cast of a Supabase row whose columns are any because its client has no Database type, the known gap AL-3142 closes by typing those reads.",
    rules: off(["anti-slop/require-safety-comment-for-type-assertion"]),
  },
  {
    reason:
      "Decision 6.8: React's documented purity repair, a value-only lazy initializer such as const [now] = useState(() => new Date()), has no setter, and the rule demands a value and setter pair.",
    rules: off(["react/hook-use-state"]),
  },
  {
    reason:
      "Decision 6.14: an arrow that returns undefined is Core's one explicit no-op, so it is allowed while no-empty-function stays fully on to catch empty, unfinished functions, and a redundant return undefined or = undefined is still an error.",
    rules: {
      "unicorn/no-useless-undefined": [
        "error",
        { checkArguments: false, checkArrowFunctionBody: false },
      ],
    },
  },
  {
    reason:
      "Decision 6.21: a focusable separator is a window splitter, which WAI-ARIA 1.2 counts as a widget, so it keeps its tab stop beside the rule's default tabpanel, while every other non-interactive tab stop stays an error; Oxlint 1.98.0 counts every separator as non-interactive, as eslint-plugin-jsx-a11y does.",
    rules: {
      "jsx-a11y/no-noninteractive-tabindex": [
        "error",
        { roles: ["tabpanel", "separator"] },
      ],
    },
  },
  {
    reason:
      "Design 4.2: a function may name a module constant or class declared below it, because it runs after the module has loaded, while a use in the same scope stays an error; == null is Core's test for null or undefined.",
    rules: {
      "no-use-before-define": ["error", { variables: false, classes: false }],
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },
  {
    reason:
      "Design 4.2: numeric limits and stylistic rewrites are not defect checks.",
    rules: off([
      "complexity",
      "class-methods-use-this",
      "prefer-destructuring",
      "no-plusplus",
      "no-bitwise",
      "unicorn/no-await-expression-member",
      "unicorn/consistent-function-scoping",
      "promise/avoid-new",
      "unicorn/no-array-for-each",
      "react/jsx-handler-names",
      "react/todo",
      "vitest/require-mock-type-parameters",
    ]),
  },
  {
    reason:
      "Design 4.2: these rewrites weaken exact intent in assertions, fixtures, mock imports and test organization.",
    rules: off([
      "vitest/prefer-to-be-truthy",
      "vitest/prefer-to-be-falsy",
      "vitest/prefer-strict-equal",
      "vitest/max-expects",
      "vitest/require-top-level-describe",
      "vitest/prefer-import-in-mock",
      "vitest/prefer-describe-function-title",
    ]),
  },
  {
    reason:
      "AL-3582: these are the Playwright twins of the Vitest rules Core and Ultracite leave off, so a browser spec keeps exact matchers, one long journey per test, its own title case and typed state above its hooks.",
    rules: off([
      "playwright/max-expects",
      "playwright/prefer-lowercase-title",
      "playwright/prefer-strict-equal",
      "playwright/require-hook",
      "playwright/require-top-level-describe",
    ]),
  },
  {
    reason:
      "AL-3582: browser specs measure layout, repeated rows, clipped labels and data-slot parts, which have no accessible role of their own to select.",
    rules: off([
      "playwright/no-get-by-title",
      "playwright/no-nth-methods",
      "playwright/no-raw-locators",
    ]),
  },
  {
    reason:
      "AL-3582: a slow compile, a payment frame or one attempt of a retry loop needs its own limit, stated at the wait it bounds.",
    rules: off([
      "playwright/no-action-timeout",
      "playwright/no-magic-timeouts",
    ]),
  },
  {
    reason:
      "AL-3582: a case built from a table needs its values in its title, and a named assertion helper is a sound last step.",
    rules: off([
      "playwright/no-template-literal-title",
      "playwright/prefer-ending-with-an-expect",
    ]),
  },
  {
    reason:
      "Design 4.2: nullable strings and booleans may be tested directly, nullable numbers never; primitives may keep ||; arrow shorthand may return void; void never handles a promise; a returned promise is awaited; constructor-named functions keep their long form.",
    rules: {
      "typescript/strict-boolean-expressions": [
        "error",
        {
          allowNullableBoolean: true,
          allowNullableString: true,
          allowNullableNumber: false,
        },
      ],
      "typescript/prefer-nullish-coalescing": [
        "error",
        { ignorePrimitives: true },
      ],
      "typescript/no-confusing-void-expression": [
        "error",
        { ignoreArrowShorthand: true },
      ],
      "typescript/no-floating-promises": ["error", { ignoreVoid: false }],
      "typescript/return-await": ["error", "always"],
      "object-shorthand": ["error", "always", { ignoreConstructors: true }],
    },
  },
];

const adaptations: DummyRuleMap = Object.fromEntries(
  adaptationGroups.flatMap((group) => Object.entries(group.rules)),
);

export const parityOptions: DummyRuleMap = {
  "no-unused-vars": [
    "error",
    {
      vars: "all",
      args: "after-used",
      caughtErrors: "all",
      ignoreRestSiblings: false,
      ignoreUsingDeclarations: false,
    },
  ],
  "typescript/ban-ts-comment": [
    "error",
    {
      "ts-check": false,
      "ts-expect-error": "allow-with-description",
      "ts-ignore": true,
      "ts-nocheck": true,
    },
  ],
  "prefer-const": [
    "error",
    { destructuring: "any", ignoreReadBeforeAssign: false },
  ],
  "no-unused-expressions": [
    "error",
    {
      allowShortCircuit: false,
      allowTaggedTemplates: false,
      allowTernary: false,
    },
  ],
};

export const parityRules = new Set<string>();
export const parityPaths = new Map<string, string[]>();
const parityGroups: OxlintOverride[] = [];

for (const { files, rules } of parity) {
  const settings: DummyRuleMap = {};

  for (const name of rules) {
    if (parityRules.has(name) || files.length === 0) {
      throw new Error(`Duplicate or unscoped parity rule: ${name}`);
    }

    parityRules.add(name);
    parityPaths.set(name, files);

    if (name !== "eslint/no-restricted-imports") {
      const id = configName(name);
      settings[id] = parityOptions[id] ?? "error";
    }
  }

  parityGroups.push({
    files,
    excludeFiles: ["**/*.config.mjs"],
    rules: settings,
  });
}

const vendoredGrid = [
  "data-grid",
  "data-grid-column-filter",
  "data-grid-column-header",
  "data-grid-column-visibility",
  "data-grid-i18n",
  "data-grid-pagination",
  "data-grid-scroll-area",
  "data-grid-table",
  "data-grid-table-virtual",
].map((name) => `packages/ui/components/reui/data-grid/${name}.tsx`);

type Restriction = {
  patterns: { group: string[]; message: string; importNames?: string[] }[];
  paths: { name: string; message: string }[];
};

const banned = (message: string, ...globs: string[]) => ({
  message,
  group: [
    ...new Set(
      globs.flatMap((glob) =>
        glob.endsWith("/**") ? [glob] : [glob, `${glob}/**`],
      ),
    ),
  ],
});

const restriction = (
  ...parts: Partial<Restriction>[]
): ["error", Restriction] => [
  "error",
  {
    patterns: parts.flatMap((part) => part.patterns ?? []),
    paths: parts.flatMap((part) => part.paths ?? []),
  },
];

const crossApp = {
  patterns: [
    banned(
      "Apps cannot import from other apps. Use @asym/* packages instead.",
      "../../apps/*",
      "../../../apps/*",
      "../../../../apps/*",
    ),
    ...["admin", "donor", "missionary"].map((app) =>
      banned(
        `Cannot import from apps/${app}. Use @asym/* packages instead.`,
        `**/apps/${app}/**`,
      ),
    ),
  ],
};

const motion = {
  patterns: [
    banned(
      "Import motion APIs from @asym/lib/motion (LazyMotion m + MotionConfig reducedMotion). See docs/ai/skills/anim/SKILL.md.",
      "motion/react",
      "framer-motion",
    ),
  ],
};

const twentyClient = {
  patterns: [
    banned(
      "App code must not import raw Twenty clients. Use stable @asym/api CRM contracts and route re-exports instead.",
      "@asym/api/crm/client",
      "@asym/api/crm/client/*",
      "@asym/api/src/crm/client",
      "@asym/api/src/crm/client/*",
      "**/packages/api/src/crm/client",
      "**/packages/api/src/crm/client/*",
      "**/packages/api/src/crm/client/**",
    ),
  ],
};

const fulfilPublish = {
  patterns: [
    banned(
      "fulfilSitePublish may be imported only by apps/admin/src/cms/publish-endpoints.ts.",
      "@asym/api/cms/publish/fulfil",
      "@asym/api/src/cms/publish/fulfil",
      "**/cms/publish/fulfil",
      "**/cms/publish/fulfil.*",
      "./fulfil",
      "../publish/fulfil",
    ),
  ],
};

const mailSender = {
  patterns: [
    {
      message:
        "Only the mail gateway may send through the provider. Use deliverMail from @asym/api/email/gateway (ADR-0218).",
      group: [
        "@asym/email",
        "@asym/email/resend",
        "**/packages/email",
        "**/packages/email/**",
        "../**/email",
        "../**/email/**",
      ],
      importNames: [
        "sendEmail",
        "sendTestEmail",
        "createResendClient",
        "createResendClientInstance",
      ],
    },
  ],
  paths: [
    {
      name: "resend",
      message:
        "The provider SDK is imported only in packages/email. Use deliverMail from @asym/api/email/gateway (ADR-0218).",
    },
  ],
};

const tableEngine = {
  paths: [
    {
      name: "@tanstack/react-table",
      message:
        "Import table values/types from the boundary module @asym/ui/components/shadcn/data-table/tanstack (relative ./tanstack within shared UI), not @tanstack/react-table directly (ADR-3). @tanstack/react-table-devtools is allowed.",
    },
  ],
};

const uiClients = {
  patterns: [
    banned(
      "Client-side surfaces must not import @supabase/*: page code reaches data through its own app's API (@asym/database/hooks).",
      "@supabase/*",
    ),
  ],
  paths: ["admin", "anonymous", "server"].map((client) => ({
    name: `@asym/database/supabase/${client}`,
    message: `UI layers must not import the ${client} database client directly.`,
  })),
};

const routeClients = {
  patterns: [
    banned(
      "Route handlers must not import Supabase clients directly; re-export handlers from @asym/api instead.",
      "@asym/database/supabase",
      "@asym/database/supabase/*",
      "@asym/database/supabase/**",
    ),
    banned(
      "Route handlers must not import @supabase/* directly; use @asym/api boundaries.",
      "@supabase/*",
    ),
  ],
  paths: [
    ...["", "/client", "/server", "/admin"].map((entry) => ({
      name: `@asym/database/supabase${entry}`,
      message: `Route handlers must not import @asym/database/supabase${entry} directly; re-export handlers from @asym/api instead.`,
    })),
    ...["@supabase/ssr", "@supabase/supabase-js"].map((name) => ({
      name,
      message: `Route handlers must not import ${name} directly; use @asym/api boundaries.`,
    })),
  ],
};

const publicContract = {
  patterns: [
    banned(
      "The public-content contract package must not import Payload. Read published content from Core releases (ADR-0229).",
      "payload",
      "payload/*",
      "@payloadcms/*",
      "@payloadcms/**",
    ),
  ],
};

const firstParty = ["apps", "packages", "tooling"];

const uiLayer = ["apps/*/components", "apps/*/features", "packages/ui"];

const routeHandlers = ["apps/*/app/api"];

const tableBoundary = [
  "packages/ui/components/shadcn/data-table/tanstack.ts",
  "packages/ui/components/shadcn/data-table/types.ts",
  "packages/ui/components/data-grid-panel/data-grid-engine.ts",
];

const appTier = [
  crossApp,
  fulfilPublish,
  twentyClient,
  motion,
  tableEngine,
  mailSender,
];

const appTierWithoutFulfil = appTier.filter((part) => part !== fulfilPublish);

const mailGateway = [
  "packages/api/src/email/gateway-core.ts",
  "packages/api/src/identity/auth-mail-store.ts",
  "packages/api/src/eve/notifications/delivery.ts",
];

const publishEndpoint = "apps/admin/src/cms/publish-endpoints.ts";
const unitTests = (area: string) => `${area}/**/*.test.{ts,tsx}`;

const authorization = [
  "packages/auth",
  "packages/api/src/auth",
  "packages/api/src/principal",
];

const displayReads = {
  patterns: [
    banned(
      "CRM display roles and relationships never decide access (AL-609).",
      "**/party-roles",
      "**/party-roles.*",
      "**/relationship-edges",
      "**/relationship-edges.*",
    ),
  ],
};

const importTiers: Reasoned[] = [
  {
    reason:
      "Design 4.3 tier 0: first-party code never imports an app or fulfilSitePublish and reaches motion only through @asym/lib/motion; each later tier repeats every ban for its paths because a later setting of this rule replaces an earlier one.",
    override: {
      files: firstParty.map((area) => `${area}/${source}`),
      rules: {
        "no-restricted-imports": restriction(
          crossApp,
          fulfilPublish,
          motion,
          mailSender,
        ),
      },
    },
  },
  {
    reason:
      "ADR-0218: the mail gateway is the one place that sends through the provider; packages/email wraps the SDK, and the sign-in mail store and the operator notifications hand the sender to the gateway.",
    override: {
      files: [`packages/email/${source}`, ...mailGateway],
      rules: {
        "no-restricted-imports": restriction(crossApp, fulfilPublish, motion),
      },
    },
  },
  {
    reason:
      "Design 4.3: the motion re-export and the provider that mounts LazyMotion and MotionConfig import motion directly and retain the cross-app and publish bans.",
    override: {
      files: ["packages/lib/motion.ts", "packages/lib/motion-provider.tsx"],
      rules: {
        "no-restricted-imports": restriction(
          crossApp,
          fulfilPublish,
          mailSender,
        ),
      },
    },
  },
  {
    reason:
      "Design 4.3 tier 1: apps import no other app, no raw Twenty client and no fulfilSitePublish, motion only through @asym/lib/motion and the table engine only through its boundary.",
    override: {
      files: [`apps/${source}`],
      rules: { "no-restricted-imports": restriction(...appTier) },
    },
  },
  {
    reason:
      "AL-2680: the publish endpoint, the one caller of fulfilSitePublish, and first-party unit tests may import it, while every other app-tier ban still applies, as in ESLint's test block; the UI-layer, Payload admin, table, contract and route blocks below ban it again, as ESLint's later blocks do.",
    override: {
      files: [publishEndpoint, ...firstParty.map(unitTests)],
      rules: { "no-restricted-imports": restriction(...appTierWithoutFulfil) },
    },
  },
  {
    reason:
      "Design 4.3 tier 2: the UI layer reaches data only through its own app's API, never through a database client.",
    override: {
      files: uiLayer.map((dir) => `${dir}/${source}`),
      rules: { "no-restricted-imports": restriction(...appTier, uiClients) },
    },
  },
  {
    reason:
      "Design 4.3: Payload's admin React tree mounts no MotionProvider or LazyMotion, so direct motion/react stays allowed there.",
    override: {
      files: firstParty.map((area) => `${area}/**/src/cms-ui/**`),
      rules: {
        "no-restricted-imports": restriction(
          crossApp,
          fulfilPublish,
          twentyClient,
          tableEngine,
          mailSender,
        ),
      },
    },
  },
  {
    reason:
      "ADR-3: the table boundary modules, the engine's module augmentation and the vendored ReUI grid import the engine.",
    override: {
      files: [...tableBoundary, ...vendoredGrid],
      rules: {
        "no-restricted-imports": restriction(
          crossApp,
          fulfilPublish,
          twentyClient,
          motion,
          uiClients,
          mailSender,
        ),
      },
    },
  },
  {
    reason: "ADR-0027: the public-content contract never imports Payload.",
    override: {
      files: [`packages/api/src/cms/public/${source}`],
      rules: {
        "no-restricted-imports": restriction(
          crossApp,
          fulfilPublish,
          twentyClient,
          motion,
          publicContract,
          mailSender,
        ),
      },
    },
  },
  ...each(
    "AL-609: authorization code cannot import display reads and retains the source, test and Payload restrictions in the same order.",
    [
      {
        files: authorization.map((area) => `${area}/${source}`),
        rules: {
          "no-restricted-imports": restriction(
            crossApp,
            fulfilPublish,
            motion,
            mailSender,
            displayReads,
          ),
        },
      },
      {
        files: authorization.map(unitTests),
        rules: {
          "no-restricted-imports": restriction(
            ...appTierWithoutFulfil,
            displayReads,
          ),
        },
      },
      {
        files: authorization.map((area) => `${area}/**/src/cms-ui/**`),
        rules: {
          "no-restricted-imports": restriction(
            crossApp,
            fulfilPublish,
            twentyClient,
            tableEngine,
            mailSender,
            displayReads,
          ),
        },
      },
    ],
  ),
  {
    reason:
      "Design 4.3 tier 3: route handlers re-export @asym/api handlers and import no Supabase client.",
    override: {
      files: routeHandlers.map((dir) => `${dir}/${source}`),
      rules: {
        "no-restricted-imports": restriction(...appTier, routeClients),
      },
    },
  },
  {
    reason:
      "Design 4.3: the health probe is excepted from tier 3 only (docs/guides/architecture/data-access-boundary.md).",
    override: {
      files: routeHandlers.map(
        (dir) => `${dir}/health/route.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`,
      ),
      rules: { "no-restricted-imports": restriction(...appTier) },
    },
  },
];

const jsxRule = (name: string) =>
  /^(jsx-a11y\/|react-perf\/|react\/(?:jsx-|button-has-type|checked-requires-onchange-or-readonly|forbid-(?:component-props|dom-props|elements)|iframe-missing-sandbox|no-(?:danger|children-prop|string-refs|unescaped-entities|unknown-property)|self-closing-comp|style-prop-object|void-dom-elements))/.test(
    name,
  );

const queryRules: DummyRuleMap = Object.fromEntries(
  [
    "exhaustive-deps",
    "no-unstable-deps",
    "stable-query-client",
    "infinite-query-property-order",
    "mutation-property-order",
  ].map((rule) => [`query/${rule}`, "error"]),
);

const playwright = scopePlaywright({ files: e2e });

const playwrightRules: DummyRuleMap = {
  ...playwright.overrides[0]?.rules,
  "playwright/missing-playwright-await": [
    "error",
    { includePageLocatorMethods: true },
  ],
  "playwright/no-skipped-test": ["error", { allowConditional: true }],
};

const runtimeEnv: { reason: string; names: string[] }[] = [
  {
    reason:
      "AL-3582: Next.js sets this itself for each server entry, so it is never a setting of the build.",
    names: ["NEXT_RUNTIME"],
  },
  {
    reason:
      "AL-3582: each app's Next config writes these into its build from files and settings its Turbo task already declares.",
    names: ["CORE_APP_BASE_PATH", "CORE_BUILD_MIGRATION_HEADS"],
  },
  {
    reason:
      "AL-3582: a shared package is compiled inside an app, and the build task of each app that needs these declares them.",
    names: [
      "FRONT_ADMIN_ORIGIN",
      "FRONT_MISSIONARY_ORIGIN",
      "GITHUB_SHA",
      "GIT_SHA",
      "VERCEL_GIT_COMMIT_SHA",
    ],
  },
  {
    reason:
      "AL-3582: request handlers, proxies and background jobs read these secrets, switches and addresses when they run, so a change needs a restart and no new build.",
    names: [
      "AGENT_CONNECTIONS_ENABLED",
      "AGENT_CONNECTIONS_ISSUER",
      "CORE_LOCAL_NAME_PORT",
      "CRON_SECRET",
      "DOCRAPTOR_API_KEY",
      "FRONT_STAMP_KEY",
      "FRONT_STAMP_KEY_ADMIN",
      "FRONT_STAMP_KEY_MISSIONARY",
      "FRONT_STAMP_KEY_PREVIOUS",
      "ACCOUNT_CLOSURE_ENABLED",
      "GUEST_GIVING_ENABLED",
      "INNGEST_*",
      "OPERATIONS_NAMES",
      "PAYOUTS_*",
      "PDF_STUDIO_*",
      "RECEIPT_FILE_RENDERING_ENABLED",
      "REPLY_CHECK_SENDING_ENABLED",
      "RESEND_RECEIVING_ENABLED",
      "SETTLEMENT_EVIDENCE_ENABLED",
      "CRM_DUPLICATE_SCAN_ENABLED",
      "STRIPE_*",
      "SUPPORT_ADDRESS_SETUP_ENABLED",
      "SUPPORT_REPLY_SENDING_ENABLED",
      "SUPPORT_REQUESTS_ENABLED",
      "TURNSTILE_SECRET_KEY",
      "UNSCANNED_FILE_UPLOADS_ENABLED",
      "VERCEL_AUTOMATION_BYPASS_SECRET",
      "VERCEL_DEPLOYMENT_ID",
    ],
  },
  {
    reason:
      "AL-3582: the Eve service and its notifications read these when they run, and Turbo never caches the Eve build.",
    names: ["EVE_*", "GITHUB_APP_*"],
  },
  {
    reason:
      "AL-3582: only the browser suites, the demo seed and the sign-in seam that serves them read these.",
    names: [
      "ASYM_E2E_*",
      "DEMO_ADMIN_EMAIL",
      "DEMO_DELIVERY_EMAIL",
      "DEMO_DONOR_EMAIL",
      "DEMO_MACHINERY_EMAIL",
      "DEMO_MISSIONARY_EMAIL",
      "DEMO_PASSWORD",
      "DEMO_TICKETING_EMAIL",
      "E2E_AUTH_*",
      "PLAYWRIGHT_BASE_URL",
      "PLAYWRIGHT_PORT",
      "VERIFY_E2E_PROJECTS",
    ],
  },
];

const allowList = runtimeEnv.flatMap((group) =>
  group.names.map((name) => `^${name.replace("*", "[A-Z0-9_]+")}$`),
);

const vitestRules: DummyRuleMap = {
  ...vitest.overrides[0]?.rules,
  "vitest/valid-expect": ["error", { maxArgs: 2 }],
};

const mockEvasionRules: DummyRuleMap = {
  "vitest/no-restricted-vi-methods": [
    "error",
    {
      mockObject:
        "Design 4.5 (MK-1): replace module mocking with dependency injection or a boundary test double.",
      importMock:
        "Design 4.5 (MK-1): replace module mocking with dependency injection or a boundary test double.",
      unmock:
        "Design 4.5 (MK-1): replace module mocking with dependency injection or a boundary test double.",
      unstable_mockModule:
        "Design 4.5 (MK-1): replace module mocking with dependency injection or a boundary test double.",
    },
  ],
  "core-testing/no-mock-evasion": "error",
};

const profiles: DummyRuleMap[] = [
  { ...core.rules, ...antiSlop.rules },
  {
    ...react.rules,
    "react/no-danger": "error",
    "react/incompatible-library": "error",
  },
  next.rules,
  vitestRules,
  mockEvasionRules,
  queryRules,
  playwrightRules,
  { "turbo/no-undeclared-env-vars": "error" },
];

const enabled = (rules: DummyRuleMap) =>
  Object.entries(rules)
    .filter(
      ([, value]) =>
        value !== undefined &&
        value !== 0 &&
        (Array.isArray(value) ? value[0] : value) !== "off",
    )
    .map(([name]) => fullName(name));

const presetOn = new Set(enabled({ ...core.rules, ...antiSlop.rules }));
const scopedPresetOn = new Set(profiles.slice(1).flatMap(enabled));

export const presetParityRules = new Set(
  [...parityRules].filter((rule) => presetOn.has(rule)),
);

export const scopedPresetParityRules = new Set(
  [...parityRules].filter(
    (rule) => !presetOn.has(rule) && scopedPresetOn.has(rule),
  ),
);

const parityOnlyRules = [...parityRules].filter(
  (rule) => !presetOn.has(rule) && !scopedPresetOn.has(rule),
);

export const policyRules = new Set([
  ...parityRules,
  ...profiles.flatMap((profile) => enabled({ ...profile, ...adaptations })),
]);

const javascript = "**/*.{js,mjs,cjs,jsx}";

const jsSyntaxExceptions = off([
  "anti-slop/no-chained-type-assertions",
  "anti-slop/no-known-value-widening",
  "anti-slop/no-object-parameters",
  "anti-slop/no-runtime-typeof",
  "anti-slop/no-unknown-parameters",
  "anti-slop/no-unknown-returns",
  "anti-slop/no-unknown-type-aliases",
  "anti-slop/no-unsafe-dictionary-type",
  "anti-slop/no-widen-then-assert",
  "typescript/no-duplicate-enum-values",
  "typescript/no-empty-object-type",
  "typescript/no-explicit-any",
  "typescript/no-extra-non-null-assertion",
  "typescript/no-misused-new",
  "typescript/no-namespace",
  "typescript/no-non-null-asserted-optional-chain",
  "typescript/no-unnecessary-type-constraint",
  "typescript/no-unsafe-declaration-merging",
  "typescript/no-unsafe-function-type",
  "typescript/no-wrapper-object-types",
  "typescript/prefer-as-const",
  "typescript/prefer-namespace-keyword",
]);

const { ignorePatterns: presetIgnores, ...corePolicy } = core;

const generatedNames = new Set([
  "**/_generated",
  "**/*.gen.*",
  "**/*.generated.*",
  "**/*.auto.*",
  "**/generated",
  "**/auto-generated",
  "**/codegen",
  "**/__generated__",
  "**/graphql-types.*",
  "**/schema.d.ts",
  "**/schema.graphql.d.ts",
  "**/worker-configuration.d.ts",
]);

const ignores: { patterns: string[]; reason: string }[] = [
  {
    patterns: presetIgnores.filter((pattern) => !generatedNames.has(pattern)),
    reason: "Ultracite excludes dependency trees, caches and build artifacts.",
  },
  {
    patterns: ["apps/admin/app/(payload)/**/importMap.js"],
    reason: "Payload regenerates its admin import map.",
  },
  {
    patterns: ["packages/database/types/currency-foundation.generated.ts"],
    reason:
      "The currency foundation type generator writes the Supabase schema projection.",
  },
  {
    patterns: ["packages/database/types/supabase.generated.ts"],
    reason:
      "The Supabase CLI generates the public database schema types from migrations.",
  },
  {
    patterns: ["apps/admin/payload-types.ts"],
    reason: "Payload generates the CMS types.",
  },
  {
    patterns: ["**/public/maplibre/**"],
    reason: "Worker bundles copied from the MapLibre package.",
  },
  { patterns: ["**/.eve/**"], reason: "Local Eve SDK service output." },
  {
    patterns: ["playwright-report/**", "test-results/**"],
    reason: "Generated browser reports and local test artifacts.",
  },
  {
    patterns: [".agents/**", ".claude/**", ".cursor/**"],
    reason: "Installed, mirrored and managed agent skills and assets.",
  },
  {
    patterns: [".next-docs/**"],
    reason: "Mirrored framework documentation.",
  },
  {
    patterns: ["docs/**"],
    reason: "Documentation, evidence and vendored skill sources.",
  },
  {
    patterns: ["tests/fixtures/skills/**"],
    reason: "Mirrored upstream skill samples, not authored test helpers.",
  },
  {
    patterns: ["tests/fixtures/capability-registry/**"],
    reason:
      "The negative compiler suite asserts the unmodified native diagnostics of these files.",
  },
  {
    patterns: ["vendor/react-pdf-packages/**"],
    reason: "Unpacked third-party PDF distributions.",
  },
  {
    patterns: ["apps/*/bones/registry.ts"],
    reason: "Boneyard generates the component registries.",
  },
];

const scoped: Reasoned[] = [
  {
    reason:
      "Design 4.2: React rules that inspect JSX apply to TSX and JSX in apps, packages and tests.",
    override: {
      files: framework.map((area) => `${area}/**/*.{tsx,jsx}`),
      rules: {
        ...Object.fromEntries(
          Object.entries(react.rules).filter(([name]) => jsxRule(name)),
        ),
        "react/no-danger": "error",
      },
    },
  },
  {
    reason:
      "Design 4.2: the rest of the React preset applies to all TypeScript in apps, packages and tests.",
    override: {
      files: framework.map((area) => `${area}/${typescript}`),
      rules: {
        ...Object.fromEntries(
          Object.entries(react.rules).filter(([name]) => !jsxRule(name)),
        ),
        "react/incompatible-library": "error",
      },
    },
  },
  {
    reason: "Design 4.2: the Next preset applies to the three apps.",
    override: {
      files: apps.map((dir) => `${dir}/${source}`),
      rules: next.rules,
    },
  },
  {
    reason:
      "Design 4.2: Vitest accepts a value and an optional failure message, including a computed string. Keep matcher and await checks on Vitest files only.",
    override: {
      files: [
        "tests/unit/**/*.test.{ts,tsx}",
        "packages/api/tests/unit/**/*.test.{ts,tsx}",
        "packages/auth/**/*.test.ts",
        "tests/integration/api-contract/**/*.test.ts",
        "packages/{api,auth}/tests/oracles/**/*.oracle.ts",
      ],
      excludeFiles: e2e,
      rules: vitestRules,
    },
  },
  {
    reason:
      "Design 4.5: MK-1 mock-evasion checks cover the files verify:module-mocks reads: everything under tests/ and each app's and package's tests/ folder, the auth package's tests and any __mocks__ folder, outside the paths ignorePatterns lists.",
    override: {
      files: [
        `tests/${source}`,
        `{apps,packages}/*/tests/${source}`,
        "packages/auth/**/*.test.ts",
        `**/__mocks__/${source}`,
      ],
      rules: mockEvasionRules,
    },
  },
  {
    reason:
      "AL-2671: all app and package id parsers must accept the full range of PostgreSQL UUIDs.",
    override: {
      files: ["apps", "packages"].map((area) => `${area}/${source}`),
      excludeFiles: tests,
      rules: { "core/prefer-guid": "error" },
    },
  },
  {
    reason:
      "AL-2728: only tests may use the seams that build a stand-in reader or swap a resource for a whole async context, so no first-party file outside the test paths uses one except the file that defines it.",
    override: {
      files: ["apps", "packages", "scripts", "tooling"].map(
        (area) => `${area}/${source}`,
      ),
      excludeFiles: tests,
      rules: { "core-testing/no-test-seam": "error" },
    },
  },
  {
    reason:
      "AL-3582: browser specs alone run Ultracite's Playwright preset, because its rules misread the tests of any other runner.",
    override: { files: e2e, rules: playwrightRules },
  },
  {
    reason:
      "AL-3582: app and package source reads an environment variable only if a Turbo task lists it or the run-time record names it, so nobody adds a setting without deciding whether the build cache must know about it.",
    override: {
      files: ["apps", "packages"].map((area) => `${area}/${source}`),
      excludeFiles: tests,
      rules: { "turbo/no-undeclared-env-vars": ["error", { allowList }] },
    },
  },
  {
    reason:
      "AL-3582: a Next config runs only during a build, so every variable it reads is a build input and the run-time record does not apply; quality-build-env.test.ts also holds each name to that app's own build task.",
    override: {
      files: ["apps/*/next.config.{js,mjs,ts,mts}"],
      rules: { "turbo/no-undeclared-env-vars": "error" },
    },
  },
  {
    reason:
      "Design 4.4: the five native TanStack Query rules apply to all TypeScript, while prefer-query-options stays optional because creating an options object for a one-off query adds no cache-key or invalidation check (AL-3300).",
    override: { files: [typescript], rules: queryRules },
  },
  {
    reason:
      "Design 4.2: the adaptations apply to every source file, and a parity rule no preset turns on is off here and returns on exactly the paths where ESLint enforces it today (PL-0), while a parity rule a top-level or scoped preset turns on keeps that preset's scope (design L5 amendments of 11 December 2026).",
    override: {
      files: [source],
      rules: { ...adaptations, ...off(parityOnlyRules) },
    },
  },
  {
    reason:
      "Design 4.1: JavaScript cannot express TypeScript declarations or add parameter and return annotations to satisfy these checks.",
    override: { files: [javascript], rules: jsSyntaxExceptions },
  },
  {
    reason:
      "AL-3506: untyped subprocess results, SDK inputs and mixed tuples leave boolean, enum, method and error contracts ambiguous even after runtime checks.",
    override: {
      files: [javascript],
      rules: off([
        "typescript/no-base-to-string",
        "typescript/no-misused-spread",
        "typescript/no-unnecessary-boolean-literal-compare",
        "typescript/no-unnecessary-type-conversion",
        "typescript/no-unsafe-enum-assignment",
        "typescript/no-unsafe-enum-comparison",
        "typescript/no-unsafe-type-assertion",
        "typescript/no-unsafe-unary-minus",
        "typescript/only-throw-error",
        "typescript/prefer-nullish-coalescing",
        "typescript/restrict-template-expressions",
        "typescript/strict-boolean-expressions",
        "typescript/unbound-method",
      ]),
    },
  },
  {
    reason:
      "AL-3506: JavaScript runners still use supported Vitest and TypeScript compatibility APIs and inference can mistake string slices for deprecated Buffer slices.",
    override: { files: [javascript], rules: off(["typescript/no-deprecated"]) },
  },
  {
    reason:
      "Design 4.2: JavaScript scripts intentionally forward callback results and use default lexical sorting, string matches and direct promise returns.",
    override: {
      files: [javascript],
      rules: off([
        "typescript/consistent-return",
        "typescript/no-confusing-void-expression",
        "typescript/no-unnecessary-template-expression",
        "typescript/prefer-regexp-exec",
        "typescript/prefer-string-starts-ends-with",
        "typescript/require-array-sort-compare",
        "typescript/return-await",
        "typescript/strict-void-return",
      ]),
    },
  },
  {
    reason:
      "Design 4.1: negative-test helpers deliberately accept invalid boundary input, so the rule applies to product code only.",
    override: {
      files: tests,
      rules: { "anti-slop/no-unknown-parameters": "off" },
    },
  },
  {
    reason:
      "Design 4.1: validators for CLI, filesystem and subprocess input cannot assume a trusted caller.",
    override: {
      files: ["scripts/**", "tooling/**"],
      excludeFiles: tests,
      rules: { "anti-slop/no-unknown-parameters": "off" },
    },
  },
  {
    reason:
      "Design L2: no new policy applies to the vendored ReUI grid's bytes, so every policy rule is off there and the parity blocks below restore the incumbent checks.",
    override: { files: vendoredGrid, rules: off(policyRules) },
  },
  ...each(
    "PL-0: each rule ESLint enforces at error today, on exactly the paths where it enforces it.",
    parityGroups,
  ),
  {
    reason:
      "Design L10: enforce the comment allowance on every first-party source path the rule owns.",
    override: { files: [source], rules: { "core/no-comments": "error" } },
  },
  {
    reason:
      "Design L10: client workspaces reach their own API only through the tenant-aware helper.",
    override: {
      files: ownApiWorkspaces.linted.map((area) => `${area}/${source}`),
      excludeFiles: ["**/*.config.mjs"],
      rules: { "own-api/no-direct-call": "error" },
    },
  },
  ...each(
    "Design L10: keep the tenant navigation helpers, adapter links and cache rules of each workspace.",
    Object.entries(tenantNavigationScopes).map(([area, helpers]) => {
      const [block] = tenantNavigationConfig({ workspace: area });

      if (block === undefined) {
        throw new Error(`Missing tenant navigation policy for ${area}`);
      }

      const rules: DummyRuleMap = {};

      for (const [name, [severity, ...options]] of Object.entries(
        block.rules,
      )) {
        if (severity !== "error") {
          throw new Error(`Expected an error for ${name}`);
        }

        rules[name] = ["error", ...options];
      }

      return {
        files: [`${area}/${source}`],
        excludeFiles: [
          "**/*.config.mjs",
          ...helpers.map((file) => `${area}/${file}`),
        ],
        rules,
      };
    }),
  ),
  ...importTiers,
  {
    reason:
      "Decision 6.7: check unsafe lifecycle aliases here and retain the other React deprecations on the ESLint bridge.",
    override: {
      files: apps.map((dir) => `${dir}/**/*.{ts,tsx,mts,cts,js,jsx,mjs}`),
      excludeFiles: ["**/*.config.mjs"],
      rules: { "react/no-unsafe": ["error", { checkAliases: true }] },
    },
  },
  {
    reason:
      "Design L2: Next.js Turbopack bundles leave import.meta.dirname undefined at runtime, so bundled Next.js app modules derive dirname from import.meta.url.",
    override: {
      files: [
        "apps/admin/payload.config.ts",
        ...apps.flatMap((dir) => [
          `${dir}/app/${source}`,
          `${dir}/src/${source}`,
          `${dir}/components/${source}`,
          `${dir}/features/${source}`,
          `${dir}/lib/${source}`,
        ]),
      ],
      rules: { "unicorn/prefer-import-meta-properties": "off" },
    },
  },
  {
    reason:
      "Design L5: ESLint never checked hook dependency lists in the nine vendored ReUI grid files (at 8241b7b8f0 the root config turned react-hooks/exhaustive-deps off there so they re-sync from the registry, and the packages/ui config never enabled it), so the parity floor keeps react/exhaustive-deps off there.",
    override: {
      files: vendoredGrid,
      rules: { "react/exhaustive-deps": "off" },
    },
  },
  {
    reason:
      "AL-3309: Playwright declares webServer.env with string values while its runner unsets an inherited variable for a key set to undefined, and these three configs clear inherited variables that way, so the assertion is the only form that keeps what their dev servers receive.",
    override: {
      files: [
        "playwright.auth-mail.config.ts",
        "playwright.guest-giving.config.ts",
        "playwright.public-release.config.ts",
      ],
      rules: { "typescript/no-unsafe-type-assertion": "off" },
    },
  },
];

const category = {
  reason:
    "Design 4.2: the policy is the rule list of the Ultracite presets and Core's blocks, each in its own scope, and without this setting Oxlint's default correctness category would also run every correctness rule of the root plugins, Vitest, Next and React among them, in every file and outside the scopes the presets give them.",
  categories: { correctness: "off" },
} satisfies { reason: string; categories: RuleCategories };

const sources = {
  "AL-3506":
    "Use inferred promise types in JavaScript, check Next build variables and returned Playwright test values, and retain Core's existing spacing conventions on Ultracite 8.4.",
  "AL-3582":
    "Start from Ultracite's whole Playwright preset and record each rule left off, and check every environment variable app and package source reads against the Turborepo task graph, because a build input Turbo does not know can be served stale from its cache.",
  "Design 4.1":
    "Anti-slop rules: each anti-slop rule has a scope and a repair, its scope is a starting proposal rather than an exemption, and a rule stays on in the test and script profiles unless a recorded reason would hold for a new, clean file of that kind (L6).",
  "Design 4.2":
    "Adaptations to the Ultracite preset: Core turns a preset rule off or configures it when its repair changes behavior with no defect to show for it, when it contradicts a Core convention or another rule, when it is an arbitrary metric or style, or when it weakens tests, keeps each adaptation in the final override block with its reason as data (L2), and scopes the React, Next, Vitest and Playwright presets to the files they inspect.",
  "Design 4.3":
    "Import boundaries: four tiers of bans, composed as the union of the bans that apply to a path because a later no-restricted-imports setting replaces an earlier one: packages never import apps and motion/react is imported only in packages/lib/motion (tier 0), apps import no other app, no raw Twenty client and no direct @tanstack/react-table (tier 1), the UI layer imports no @supabase/* and no admin or server database client (tier 2), and route handlers import no Supabase client except the health route's probe (tier 3). Across tiers 0 and 1, fulfilSitePublish is imported only by the admin publish endpoint and by unit tests outside the UI layer, Payload's admin UI, the table boundary, the public-content contract and route handlers, and every first-party unit test carries tier 1's other bans. Every incumbent ban is ported with its file-specific exceptions (the motion modules, Payload's admin UI, the table boundary and the vendored grid files, the health route, the public-content contract), and the motion modules retain the publish ban while they import motion directly. Every tier also bans the provider's mail sender, which only packages/email, the mail gateway and the two modules that hand it the sender may import (ADR-0218).",
  "Design 4.4":
    "TanStack libraries: Query runs five rules in Oxlint and two on the ESLint bridge, the table engine is reached only through its boundary, and a repair in a file that imports a TanStack library runs that library's existing suites, so keys, invalidation, cancellation and the shared table adapter keep working.",
  "Design 4.5":
    "Repairs: no finding is repaired with any, a disguised assertion or cast helper, an always-true guard, a boilerplate directive reason, a way around mock detection, a loosened negative test or a removed runtime check, and MK-1 closes the known ways around mock detection with the stock vi method deny list and one small JS-plugin rule before any mock is repaired.",
  "Design L2":
    "One lint config: oxlint.config.mts owns the policy and records the reason for each ignore, adaptation and scoped override as data. The vendored ReUI grid files get no new-policy rule. JavaScript uses inferred types subject to the preset and the documented JavaScript exceptions.",
  "Design L5":
    "Existing violations: at the linter cutover the root policy and the ESLint bridges preserve every incumbent error rule in its scope, the parity blocks are built from tooling/quality/parity-rules.json, and a rule the repository enforces is never pending on the paths where it is enforced.",
  "Design L10":
    "Native plugins and ESLint bridges: Oxlint loads Core's own rules, own-api/no-direct-call, the tenant-navigation rules and core/no-comments, keeping their workspace selectors, helper exclusions, adapter links and per-file comment allowances, while the rules Oxlint cannot yet carry stay on three narrow ESLint bridges.",
  "Decision 6.1":
    "The owner's decision turns anti-slop/require-safety-comment-for-type-assertion off as a Core adaptation, because it only demands a SAFETY comment that the comment ban forbids, while typescript/no-unsafe-type-assertion, no-chained-type-assertions and no-widen-then-assert still catch unsafe casts and a necessary one carries a disable directive that states its invariant and a tracking reference.",
  "Decision 6.7":
    "typescript/no-deprecated, which upstream names as the successor of react/no-deprecated, is cleared in the three app workspaces so that it covers the apps, and react/no-deprecated stays on the ESLint bridge in its app scopes because native lifecycle checks alone miss legacy APIs (design L10).",
  "Decision 6.8":
    "react/hook-use-state joins the group that preserves Core's conventions, because Core's useState naming does not follow it, the useSyncExternalStore clock avoids it anyway, and keeping it would mean repairing two accepted sites again.",
  "Decision 6.13":
    "The owner decided on 10 December 2026 not to adopt Ultracite's Landmines preset wholesale: each Landmines rule is taken on its own merits by current best practice, adopted only with zero findings or with its repairs in the same change, and a rule that is not adopted is recorded off with a one-line reason.",
  "Decision 6.14":
    "A deliberate no-op is an arrow that returns undefined: unicorn/no-useless-undefined is set with checkArrowFunctionBody false and no-empty-function stays on to catch unfinished functions, while a redundant return undefined or = undefined stays an error.",
  "Decision 6.21":
    "The owner moved the toolchain to TSRS 7.1.0, TypeScript 7.1.2, Oxlint 1.98.0 and Bun 1.5.0 on 19 December 2026, and since Oxlint 1.98.0 counts every separator as non-interactive while a focusable separator is a window splitter, a widget in WAI-ARIA 1.2, jsx-a11y/no-noninteractive-tabindex counts separator as interactive beside its default tabpanel.",
  "PL-0":
    "Task PL-0 lists every rule the incumbent ESLint configs enforced at error, with its scope and its Oxlint equivalent, bridge or stated gap, and sees one seeded violation per rule fail through Oxlint before ESLint is retired (tooling/quality/eslint-parity.json).",
} satisfies Record<string, string>;

const omittedLandminesByPresetLevel = {
  error: {
    "landmines/colocated-tests":
      "Decision 6.13: central suites intentionally exercise several workspaces through their public interfaces.",
    "landmines/no-clipboard-read-text":
      "Decision 6.13: Core runs browser checks in Playwright and has no browser-mode Vitest files sharing a clipboard.",
    "landmines/no-cold-import-in-test":
      "Decision 6.13: module initialization tests set up their environment before importing the code under test.",
    "landmines/no-cold-start-in-test":
      "Decision 6.13: CLI tests must start the actual command with each case's inputs and environment.",
    "landmines/no-comments":
      "Decision 6.13: the Core ratchet preserves machine directives and enforces each file's decreasing allowance.",
    "landmines/no-conditional-expect":
      "Decision 6.13: Vitest and Playwright already reject conditional assertions in their respective test files.",
    "landmines/no-elapsed-time-bound":
      "Decision 6.13: subprocess deadline tests must detect a command that fails to terminate within a real time limit.",
    "landmines/no-explicit-return-types":
      "Decision 6.13: declared return types protect public API and monetary contracts from accidental widening.",
    "landmines/no-fixed-sleep":
      "Decision 6.13: concurrency tests exercise deliberate timing windows alongside waits that need observable readiness signals.",
    "landmines/no-flake-masking":
      "Decision 6.13: explicit deadlines bound real subprocess and database checks independently of retries.",
    "landmines/no-imported-mutation":
      "Decision 6.13: the rule also rejects scoped changes to imported fixtures that tests restore after each case.",
    "landmines/no-parameter-branch":
      "Decision 6.13: a table can drive common assertions and additional checks specific to a single case.",
    "landmines/no-self-container-query":
      "Decision 6.13: an element can legitimately query an ancestor while providing a container for its children.",
    "landmines/no-shared-signal":
      "Decision 6.13: the rule treats a controller that protects a suite fixture as if each test could abort it.",
    "landmines/no-silent-catch":
      "Decision 6.13: a cleanup chain can safely consume its own rejection while the caller handles the original promise.",
    "landmines/no-stale-render-assertion":
      "Decision 6.13: the rule only inspects Vitest browser-mode files and misses Core's jsdom hook tests.",
    "landmines/no-styling-class-assertion":
      "Decision 6.13: the rule only inspects browser-mode Vitest tests and cannot check Core's Playwright assertions.",
    "landmines/no-test-doubles":
      "Decision 6.13: tests must isolate external services while MK-1 targets mocks of the implementation under test.",
    "landmines/no-unsignaled-poll":
      "Decision 6.13: browser and session tests need observable completion events before their polling can be replaced safely.",
    "landmines/package-exports":
      "Decision 6.13: checking every source file repeats a single manifest error and misses packages with no linted source.",
    "landmines/strict-msw":
      "Decision 6.13: no suite starts an MSW server or worker for this rule to check.",
    "landmines/test-file-names":
      "Decision 6.13: the runner configurations distinguish browser specs, acceptance tests and oracle files by name.",
  },
  off: {
    "landmines/declared-test-inputs":
      "Decision 6.13: Turbo does not cache Core's root Vitest runs, so cross-workspace fixtures need no task inputs.",
    "landmines/max-exports-per-module":
      "Decision 6.13: a public package entry point must expose the related APIs its consumers import.",
    "landmines/max-file-lines":
      "Decision 6.13: splitting a cohesive module at a fixed line count can scatter its invariants.",
    "landmines/max-files-per-directory":
      "Decision 6.13: the number of sibling files says little about the boundaries of a component library.",
    "landmines/no-github-scripts":
      "Decision 6.13: a path-only ban flags even reviewed CI helpers without checking which workflow invokes them.",
    "landmines/no-inline-hex-encoding":
      "Decision 6.13: the rule also flags the implementation of a shared encoding helper on Core's pinned Node runtime.",
    "landmines/no-prefix-cluster":
      "Decision 6.13: the shared prefix of sibling files alone does not establish a new module boundary.",
    "landmines/no-project-max-workers":
      "Decision 6.13: the rule mistakes a named root Vitest configuration for a nested project with ignored worker settings.",
    "landmines/no-scripts-directory":
      "Decision 6.13: Core keeps its CLI entry points and their focused tests in dedicated scripts directories.",
    "landmines/package-scripts":
      "Decision 6.13: the required task names exclude Core's scoped checks and the rule rejects our Node launchers.",
    "landmines/padding-between-statements":
      "Decision 6.13: anti-slop already checks readable spacing and the stricter blank lines would reformat unrelated code.",
    "landmines/test-dir-only-cross-functional":
      "Decision 6.13: the rule treats unit tests in a local test directory as misplaced even beside their implementation.",
  },
};

export const reasons = {
  sources,
  landmines: omittedLandminesByPresetLevel,
  ignores,
  category,
  adaptations: adaptationGroups,
  runtimeEnv,
  overrides: scoped,
};

export default defineConfig({
  extends: [corePolicy, antiSlop],
  categories: category.categories,
  plugins: [...core.plugins, ...react.plugins, ...next.plugins, "vitest"],
  jsPlugins: [
    ...antiSlop.jsPlugins,
    { name: "own-api", specifier: "./tooling/quality/own-api.mjs" },
    {
      name: "tenant-navigation",
      specifier: "./tooling/quality/tenant-navigation.mjs",
    },
    { name: "core", specifier: "./tooling/quality/no-comments.mjs" },
    {
      name: "core-testing",
      specifier: "./tooling/quality/no-mock-evasion.mjs",
    },
    { name: "query", specifier: "@tanstack/eslint-plugin-query" },
    ...playwright.jsPlugins,
    { name: "turbo", specifier: "eslint-plugin-turbo" },
  ],
  settings: {
    next: { rootDir: apps },
    playwright: { globalAliases: { test: ["test"], expect: ["expect"] } },
  },
  env: { ...core.env },
  options: { respectEslintDisableDirectives: false },
  ignorePatterns: ignores.flatMap((ignore) => ignore.patterns),
  overrides: scoped.map((entry) => entry.override),
});
