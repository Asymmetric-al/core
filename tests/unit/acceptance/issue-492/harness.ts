/**
 * #492 shared fixtures (spec r1, issue comment 6386501770; approved in
 * 6386521560). Owned by Acceptance. Modules are imported lazily so each test
 * fails for its own reason while the slice is missing.
 *
 * Amended by AL-2675 (WP2a; plan 5.1, 5.4; ADR-0210 amendment of
 * 2026-11-17): ten new capabilities with their default holders, one bundle
 * per staff sub-role (B05), the tenant administrator's bundle, and
 * `platform_admin` retired: its contribution-settings bundle moves to
 * `tenant_admin`, and approving a widening has no holder until Phase 12.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import ts from "typescript";
import { expect } from "vitest";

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

export const NEW = [...STAFF_CONTENT, ...TENANT_ADMINISTRATION, "care.access"];
export const MISSIONARY = ["partners.add"];
export const HELD_BY_NO_BUNDLE = ["eve.manage"];

export const ALL = [
  ...CONTRIB,
  ...STAFF,
  ...PERMS,
  ...NEW,
  ...MISSIONARY,
  ...HELD_BY_NO_BUNDLE,
];

export const SUBROLES = words("finance mobilizer development hr member_care");

export const CODES = words(`missing_context foreign_tenant inactive_source
  multiple_assignments unknown_subject tenant_overrides_dormant`);

/** Spec In 2 bundles (tiers 3 / 5 / 8 / 10 since AL-2681) and the default-subject table. */
export const BUNDLES: Record<string, string[]> = {
  staff_base: STAFF,
  donor_care: CONTRIB.slice(0, 3),
  finance_staff: CONTRIB.slice(0, 5),
  finance_approver: CONTRIB.slice(0, 8),
  contribution_admin: CONTRIB,
  staff_finance: [...STAFF_CONTENT, ...CONTRIB.slice(0, 5)],
  staff_mobilizer: [...STAFF_CONTENT, ...CONTRIB.slice(0, 3)],
  staff_development: [
    ...STAFF_CONTENT,
    ...CONTRIB.slice(0, 3),
    "web_studio.publish",
  ],
  staff_hr: [...STAFF_CONTENT, ...CONTRIB.slice(0, 3)],
  staff_member_care: [...STAFF_CONTENT, ...CONTRIB.slice(0, 3), "care.access"],
  tenant_administration: TENANT_ADMINISTRATION,
  permissions_viewer: [VIEW],
  permissions_proposer: [VIEW, PROPOSE],
  permissions_approver: PERMS,
  missionary_partners: MISSIONARY,
};

export const DEFAULTS: Record<string, string[]> = {
  "member:donor": [],
  "member:missionary": ["missionary_partners"],
  ...Object.fromEntries(
    SUBROLES.map((s) => [`staff:${s}`, ["staff_base", `staff_${s}`]]),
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

export const assignment = (role: string, staffRole: string | null, o = {}) => ({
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
    return assignment(tail!, null);
  }

  if (head === "staff") {
    return assignment("staff", tail!);
  }

  return named(subject);
};

export const ctx = (...sources: object[]) => ({ tenantId: T, sources });

// oxlint-disable-next-line typescript/no-explicit-any -- lazily imported while modules may be missing (AL-492)
type Mod = Record<string, any>;

function moduleFile(name: string) {
  const file = `${CAP_DIR}/${name}.ts`;
  expect(existsSync(file), `${file} must exist (spec In 1-5)`).toBe(true);

  return file;
}

export async function load(name: string): Promise<Mod> {
  const file = moduleFile(name);

  return (await import(/* @vite-ignore */ resolve(file))) as Mod;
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

/** Resolves one subject's default source untyped (Reflect.apply, no casts). */
export async function resolveFor(subject: string, ...rest: unknown[]) {
  const { resolveEffectiveCapabilities: fn } = await load(
    "effective-capabilities",
  );

  const args = [ctx(sourceFor(subject)), ...rest];

  return Reflect.apply(fn, undefined, args) as string[];
}

/** Calls the resolver untyped (Reflect.apply, no casts) and returns the thrown error. */
export async function thrown(...args: unknown[]) {
  const { resolveEffectiveCapabilities: fn } = await load(
    "effective-capabilities",
  );

  const { CapabilityResolutionError } = await load("errors");
  let result: unknown;

  try {
    result = Reflect.apply(fn, undefined, args);
  } catch (error) {
    expect(error).toBeInstanceOf(CapabilityResolutionError);

    return error as Error & { code: string };
  }

  throw new Error(`expected a throw, got ${JSON.stringify(result)}`);
}

/**
 * Type-checks the capability files plus virtual fixture files placed in
 * CAP_DIR, with optional in-memory rewrites of real files. Returns diagnostics.
 */
export function typecheck(
  virtual: Record<string, string>,
  rewrite: Record<string, (src: string) => string> = {},
) {
  const cfg = ts.readConfigFile("packages/auth/tsconfig.json", (file) =>
    ts.sys.readFile(file),
  );

  const { options: base } = ts.parseJsonConfigFileContent(
    cfg.config,
    ts.sys,
    resolve("packages/auth"),
  );

  const off = { noUnusedLocals: false, noUnusedParameters: false };
  const options = { ...base, ...off, noEmit: true, incremental: false };
  const files = new Map<string, string>();

  for (const [f, src] of Object.entries(virtual)) {
    files.set(resolve(CAP_DIR, f), src);
  }

  for (const [f, edit] of Object.entries(rewrite)) {
    files.set(resolve(f), edit(read(f)));
  }

  const get = (f: string) => files.get(resolve(f));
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

  const roots = MODULES.map((m) => resolve(CAP_DIR, `${m}.ts`));
  const all = [...roots.filter(existsSync), ...files.keys()];
  const program = ts.createProgram(all, options, host);

  return ts.getPreEmitDiagnostics(program).map((d) => ({
    file: relative(".", d.file?.fileName ?? "."),
    line: 1 + (d.file?.getLineAndCharacterOfPosition(d.start ?? 0).line ?? -1),
    code: d.code,
  }));
}

export const inCapDir = (d: { file: string }) => dirname(d.file) === CAP_DIR;

/** Capability-file diagnostics after an in-memory edit of `file` (baseline must be clean). */
export function errorsAfter(file: string, edit: (src: string) => string) {
  expect(typecheck({}).filter(inCapDir), "baseline compiles clean").toEqual([]);

  return typecheck({}, { [file]: edit }).filter(inCapDir);
}
