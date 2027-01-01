import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { expect } from "vitest";
import { z } from "zod";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { compileNativeOverlay } from "../../../setup/native-compiler";
import { isString } from "../../helpers/workflow-values";

export const CAP_DIR = "packages/auth/capabilities";
export const DOC = "docs/security/capability-spine/registry.md";
export const words = (s: string) => s.trim().split(/\s+/);

export const MODULES = words(
  "registry bundles errors effective-capabilities rows",
);

export const sorted = (xs: Iterable<string>) => [...xs].sort();

export const read = (f: string) =>
  existsSync(f) ? readFileSync(f, "utf-8") : "";

/** The 10 ContributionCapability keys since AL-2681 retired retry_crm_post, in tier order (3 / 5 / 8 / 10). */
export const CONTRIB = words(`contributions.view_detail
  contributions.request_corrections contributions.manage_table_preferences
  contributions.apply_corrections contributions.manage_receipts
  contributions.approve_corrections
  contributions.run_refunds contributions.use_provider_actions
  contributions.manage_settings crm.gift_history.manage_view_defaults`);

export const STAFF = words(
  "admin.dashboard.access admin.crm.manage admin.gifts.manage admin.reports.view",
);

export const VIEW = "permissions.view";
export const PROPOSE = "permissions.propose_widening";
export const APPROVE = "permissions.approve_widening";

export const PERMS = [VIEW, PROPOSE, APPROVE];

/** AL-2675: plan 5.4's new capabilities. */
export const STAFF_CONTENT = words("web_studio.edit updates.review");

export const TENANT_ADMINISTRATION = words(`people.manage_members people.erase
  sites.manage payments.manage_account web_studio.publish
  safety.restrict_publication imports.commit`);

export const ACCOUNTING = words(
  "accounting.view accounting.manage_setup accounting.confirm_policy accounting.release accounting.adjust_closed_periods",
);

export const OPEN_CLOSED_PERIODS = ["accounting.open_closed_periods"];

export const WORKSPACE_GUIDE = ["workspace_guide.manage"];
export const WORKSPACE_RESOURCES = ["workspace_resources.manage"];

export const FIELD_ACCOUNTS = [
  "field_accounts.view",
  "field_accounts.view_assignments",
  "field_accounts.manage_assignments",
  "field_accounts.manage_records",
];

export const FIELD_ACCOUNT_PEOPLE = ["field_accounts.manage_people"];
export const PUBLICATION = ["field_accounts.manage_publication"];

export const SUPPORT_CYCLES = [
  "field_accounts.close_cycles",
  "field_accounts.view_integrity",
  "field_accounts.repair_integrity",
];

export const OPENING = [
  "field_accounts.prepare_opening",
  "field_accounts.start",
  "field_accounts.correct_opening",
];

export const EXPENSES = [
  "expenses.manage_program",
  "expenses.activate_program",
  "expenses.assign_reviewer",
  "expenses.cancel_program",
  "expenses.review",
  "expenses.reimburse",
];

export const NEW = [...STAFF_CONTENT, ...TENANT_ADMINISTRATION, "care.access"];
export const MISSIONARY_PARTNERS = ["partners.add"];

export const MISSIONARY_SUPPORT = [
  "field_accounts.view_own",
  "expenses.submit_own",
];

export const MISSIONARY = [...MISSIONARY_SUPPORT, ...MISSIONARY_PARTNERS];

export const REPLY_ADDRESSES = ["system_messages.reply.manage"];

export const DATA_TOOLS = words(`imports.view imports.prepare imports.run
  imports.replace_values imports.clear_values imports.reverse imports.switch`);

export const HELD_BY_NO_BUNDLE = ["eve.manage", ...DATA_TOOLS];

export const ALL = [
  ...CONTRIB,
  ...STAFF,
  ...PERMS,
  ...NEW,
  ...ACCOUNTING,
  ...OPEN_CLOSED_PERIODS,
  ...WORKSPACE_GUIDE,
  ...WORKSPACE_RESOURCES,
  ...FIELD_ACCOUNTS,
  ...FIELD_ACCOUNT_PEOPLE,
  ...PUBLICATION,
  ...SUPPORT_CYCLES,
  ...OPENING,
  ...EXPENSES,
  ...MISSIONARY,
  ...REPLY_ADDRESSES,
  ...HELD_BY_NO_BUNDLE,
];

export const SUBROLES = [
  "finance",
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const;

export const CODES = words(`missing_context foreign_tenant inactive_source
  multiple_assignments unknown_subject tenant_overrides_dormant`);

/** Spec In 2 bundles (tiers 3 / 5 / 8 / 10 since AL-2681) and the default-subject table. */
export const BUNDLES = {
  staff_base: STAFF,
  donor_care: CONTRIB.slice(0, 3),
  finance_staff: CONTRIB.slice(0, 5),
  finance_approver: CONTRIB.slice(0, 8),
  contribution_admin: CONTRIB,
  staff_finance: [
    ...STAFF_CONTENT,
    ...CONTRIB.slice(0, 7),
    ...ACCOUNTING,
    ...FIELD_ACCOUNTS,
    ...FIELD_ACCOUNT_PEOPLE,
    ...PUBLICATION,
    ...SUPPORT_CYCLES,
    ...OPENING,
    ...EXPENSES,
  ],
  staff_mobilizer: [...STAFF_CONTENT, ...CONTRIB.slice(0, 3)],
  staff_development: [
    ...STAFF_CONTENT,
    ...CONTRIB.slice(0, 3),
    "web_studio.publish",
  ],
  staff_hr: [...STAFF_CONTENT, ...CONTRIB.slice(0, 3)],
  staff_member_care: [...STAFF_CONTENT, ...CONTRIB.slice(0, 3), "care.access"],
  tenant_administration: [
    ...TENANT_ADMINISTRATION,
    ...ACCOUNTING,
    ...OPEN_CLOSED_PERIODS,
    ...WORKSPACE_GUIDE,
    ...WORKSPACE_RESOURCES,
    ...REPLY_ADDRESSES,
    ...FIELD_ACCOUNTS,
  ],
  permissions_viewer: [VIEW],
  permissions_proposer: [VIEW, PROPOSE],
  permissions_approver: PERMS,
  missionary_partners: MISSIONARY_PARTNERS,
  missionary_support: MISSIONARY_SUPPORT,
};

export const DEFAULTS = {
  "member:donor": [],
  "member:missionary": ["missionary_partners", "missionary_support"],
  ...Object.fromEntries(
    SUBROLES.map((s): [string, string[]] => [
      `staff:${s}`,
      ["staff_base", `staff_${s}`],
    ]),
  ),
  tenant_admin: [
    "staff_base",
    "contribution_admin",
    "permissions_proposer",
    "tenant_administration",
  ],
};

export const SUBJECTS = Object.keys(DEFAULTS);

export function members(
  groups: Readonly<Partial<Record<string, readonly string[]>>>,
  name: string,
) {
  const group = groups[name];

  if (!group) {
    throw new TypeError(`Missing group ${name}`);
  }

  return group;
}

export const expected = (subject: string) =>
  [
    ...new Set(members(DEFAULTS, subject).flatMap((b) => members(BUNDLES, b))),
  ].sort();

/** Fixture ids are distinctive so the non-disclosure scan can find them. */
export const T = "tnt-7f3a91";
export const T2 = "tnt-c40e22";

export const assignment = (
  role: string | undefined,
  staffRole: string | null | undefined,
  o = {},
) => ({
  kind: "assignment",
  assignmentId: `asg-${role}-${staffRole ?? "none"}-5d1`,
  tenantId: T,
  role,
  staffRole,
  isActive: true,
  ...o,
});

export const named = (subject: string, o = {}) => ({
  kind: "named",
  grantId: `grt-${subject}-9b4`,
  tenantId: T,
  subject,
  active: true,
  ...o,
});

export const sourceFor = (subject: string) => {
  const [head, tail] = subject.split(":");

  if (head === "member") {
    return assignment(tail, null);
  }

  if (head === "staff") {
    return assignment("staff", tail);
  }

  return named(subject);
};

export const ctx = (...sources: object[]) => ({ tenantId: T, sources });

function moduleFile(name: string) {
  const file = `${CAP_DIR}/${name}.ts`;
  expect(existsSync(file), `${file} must exist (spec In 1-5)`).toBe(true);

  return file;
}

export async function load(name: string) {
  const file = moduleFile(name);
  const loaded: unknown = await import(/* @vite-ignore */ path.resolve(file));

  if (!isRecord(loaded)) {
    throw new TypeError(`Missing module exports for ${name}`);
  }

  return loaded;
}

export function loadRegistry() {
  moduleFile("registry");

  return import("../../../../packages/auth/capabilities/registry");
}

export function loadBundles() {
  moduleFile("bundles");

  return import("../../../../packages/auth/capabilities/bundles");
}

export function loadRows() {
  moduleFile("rows");

  return import("../../../../packages/auth/capabilities/rows");
}

export function loadFreeze() {
  moduleFile("freeze");

  return import("../../../../packages/auth/capabilities/freeze");
}

export async function loadResolver() {
  const { resolveEffectiveCapabilities } = await load("effective-capabilities");

  return z
    .function({ input: z.array(z.unknown()) })
    .parse(resolveEffectiveCapabilities);
}

export async function resolveFor(subject: string, ...rest: unknown[]) {
  const resolve = await loadResolver();
  const result = resolve(ctx(sourceFor(subject)), ...rest);

  if (!Array.isArray(result) || !result.every(isString)) {
    throw new TypeError("Expected a capabilities array");
  }

  return result;
}

export async function thrown(...args: unknown[]) {
  const resolve = await loadResolver();
  moduleFile("errors");

  const { CapabilityResolutionError } =
    await import("../../../../packages/auth/capabilities/errors");

  let result: unknown;

  try {
    result = resolve(...args);
  } catch (error) {
    expect(error).toBeInstanceOf(CapabilityResolutionError);

    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      !isString(error.code)
    ) {
      throw error;
    }

    return error;
  }

  throw new Error(`expected a throw, got ${JSON.stringify(result)}`);
}

const AUTH_CONFIG = "packages/auth/tsconfig.json";

const CHECK_OPTIONS = {
  noUnusedLocals: false,
  noUnusedParameters: false,
  noEmit: true,
  incremental: false,
};

function capabilityInputs(
  virtual: Record<string, string>,
  rewrite: Record<string, (src: string) => string>,
) {
  const files = new Map<string, string>();

  for (const [f, src] of Object.entries(virtual)) {
    files.set(path.resolve(CAP_DIR, f), src);
  }

  for (const [f, edit] of Object.entries(rewrite)) {
    files.set(path.resolve(f), edit(read(f)));
  }

  const roots = MODULES.map((m) => path.resolve(CAP_DIR, `${m}.ts`));

  return { files, roots: [...roots.filter(existsSync), ...files.keys()] };
}

function capabilityProgram(
  virtual: Record<string, string>,
  rewrite: Record<string, (src: string) => string>,
) {
  const cfg = ts.readConfigFile(AUTH_CONFIG, (file) => ts.sys.readFile(file));

  const { options: base } = ts.parseJsonConfigFileContent(
    cfg.config,
    ts.sys,
    path.resolve("packages/auth"),
  );

  const options = { ...base, ...CHECK_OPTIONS };
  const { files, roots } = capabilityInputs(virtual, rewrite);
  const get = (f: string) => files.get(path.resolve(f));
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const readFile = host.readFile.bind(host);
  host.fileExists = (f) => get(f) !== undefined || fileExists(f);
  host.readFile = (f) => get(f) ?? readFile(f);
  host.getSourceFile = (f, lang, ...rest) => {
    const text = get(f);

    if (text === undefined) {
      return getSourceFile(f, lang, ...rest);
    }

    return ts.createSourceFile(f, text, lang);
  };

  return ts.createProgram(roots, options, host);
}

function located(d: ts.Diagnostic) {
  return {
    file: path.relative(".", d.file?.fileName ?? "."),
    line: 1 + (d.file?.getLineAndCharacterOfPosition(d.start ?? 0).line ?? -1),
    code: d.code,
  };
}

/**
 * Type-checks the capability files plus virtual fixture files placed in
 * CAP_DIR, with optional in-memory rewrites of real files. Returns diagnostics.
 */
export function typecheck(
  virtual: Record<string, string>,
  rewrite: Record<string, (src: string) => string> = {},
) {
  return ts
    .getPreEmitDiagnostics(capabilityProgram(virtual, rewrite))
    .map(located);
}

export function nativeTypecheck(
  virtual: Record<string, string>,
  rewrite: Record<string, (src: string) => string> = {},
) {
  const { files, roots } = capabilityInputs(virtual, rewrite);

  const { diagnostics } = compileNativeOverlay({
    config: path.resolve(AUTH_CONFIG),
    compilerOptions: CHECK_OPTIONS,
    roots,
    files,
  });

  return diagnostics.map((d) => ({
    file: path.relative(".", d.file),
    line: d.line,
    code: d.code,
  }));
}

export function syntaxErrorsAfter(file: string, edit: (src: string) => string) {
  return capabilityProgram({}, { [file]: edit })
    .getSyntacticDiagnostics()
    .map(located);
}

export const inCapDir = (d: { file: string }) =>
  path.dirname(d.file) === path.normalize(CAP_DIR);

/** Capability-file diagnostics after an in-memory edit of `file` (baseline must be clean). */
export function errorsAfter(
  file: string,
  edit: (src: string) => string,
  check = typecheck,
) {
  expect(check({}).filter(inCapDir), "baseline compiles clean").toEqual([]);

  return check({}, { [file]: edit }).filter(inCapDir);
}

export const COMPILERS: [string, typeof typecheck][] = [
  ["the classic compiler", typecheck],
  ["the native compiler", nativeTypecheck],
];
