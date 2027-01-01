#!/usr/bin/env node
// Service-role client gate (#2253, Samson Q4 + addendum 1). Fails when code
// under apps/, packages/, scripts/ or tooling/ gains a bare service-role
// client site beyond the frozen, shrink-only allowlist in
// docs/security/service-role-client-allowlist.json. Run by test:unit and by
// `bun run verify:service-role-clients`. See docs/security/tenant-guard.md.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import ts from "typescript";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");

export const ALLOWLIST_PATH =
  "docs/security/service-role-client-allowlist.json";

export const KINDS = [
  "admin_client",
  "service_role_key",
  "workflow_admin_wrapper",
  "operation_admin_context",
  "visitor_forwarding_fetch",
];

// The key name is assembled here so this file holds no site of its own and is
// scanned like any other file, with no self-exemption.
const KEY_NAME = ["SERVICE", "ROLE", "KEY"].join("_");
const SECRET_KEY_NAME = ["SUPABASE", "SECRET", "KEY"].join("_");

const KEY_RE = new RegExp(
  `(?<![A-Za-z0-9_])(?:(?:SUPABASE_)?${KEY_NAME}|${SECRET_KEY_NAME})(?![A-Za-z0-9_])`,
  "g",
);

/** The modules whose bindings are tracked, by the site kind they produce. */
const MODULES = [
  {
    kind: "admin_client",
    file: "packages/database/supabase/admin",
    alias: "@asym/database/supabase/admin",
    names: ["getAdminClient", "createAdminClient"],
  },
  {
    kind: "workflow_admin_wrapper",
    file: "packages/api/src/workflows/admin-client",
    names: ["requireWorkflowAdminClient"],
  },
  {
    kind: "operation_admin_context",
    file: "packages/api/src/shared/with-operation",
    names: ["withPlatformOperation"],
  },
  ...["donor", "missionary"].map((portal) => ({
    kind: "operation_admin_context",
    file: `packages/api/src/${portal}-portal/route-helpers`,
    names: [
      portal === "donor"
        ? "runDonorPortalOperation"
        : "runMissionaryPortalOperation",
    ],
  })),
  {
    kind: "visitor_forwarding_fetch",
    file: "packages/api/src/auth/auth-links",
    names: ["visitorForwardingFetch"],
  },
];

const SCAN_ROOTS = ["apps", "packages", "scripts", "tooling"];
const SOURCE_RE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

// *.test.*, *.spec.* and *.d.ts by file name only; these directory names at
// any depth. The repo-root tests/ tree is outside SCAN_ROOTS, so a tests/
// directory inside a scan root is scanned.
const EXCLUDED_DIR_RE = /(^|\/)(__tests__|e2e|node_modules|\.next|dist)\//;
const EXCLUDED_NAME_RE = /\.d\.ts$|\.(test|spec)\./;

export const isExcluded = (file) =>
  EXCLUDED_NAME_RE.test(path.posix.basename(file)) ||
  EXCLUDED_DIR_RE.test(file);

export const isExempt = (file) =>
  file === "packages/database/supabase/admin.ts";

export const CEILING_ROWS = `
packages/api/src/agents/database.ts admin_client 1 ruling:D-2898
packages/api/src/auth/auth-links.ts service_role_key 1 ruling:D-266-Q2
packages/api/src/auth/doorway-password.ts visitor_forwarding_fetch 2 ruling:D-2910
packages/api/src/auth/password.ts visitor_forwarding_fetch 2 ruling:D-2910
packages/api/src/auth/sign-in.ts visitor_forwarding_fetch 1 ruling:D-2910
packages/api/src/cms/publish/fulfil.ts admin_client 1 ruling:W7-R1
packages/api/src/donate/guest/intake-route.ts admin_client 1 ruling:W8-R17
packages/api/src/email/sender-secrets.ts admin_client 1 ruling:W4b-R26
packages/api/src/email/webhooks/resend.ts admin_client 1
packages/api/src/eve/launch-readiness/route.ts operation_admin_context 1
packages/api/src/health/db.ts admin_client 1
packages/api/src/identity/auth-mail-store.ts admin_client 1 ruling:D-2910
packages/api/src/identity/domains.ts admin_client 1 ruling:D-2910
packages/api/src/identity/operator-code-ledger.ts admin_client 1 ruling:D-2910
packages/api/src/identity/protected-links.ts admin_client 1 ruling:D-2910
packages/api/src/identity/record-staff-proof.ts admin_client 1 ruling:D-2910
packages/api/src/identity/sign-in-limits.ts admin_client 1 ruling:D-2910
packages/api/src/identity/tenant-guard.ts admin_client 1 ruling:D-2910
packages/api/src/operator/mfa.ts visitor_forwarding_fetch 1 ruling:D-2910
packages/api/src/receipt-files/donor-route.ts admin_client 1 ruling:W8-R45
packages/api/src/receipt-files/staff-route.ts operation_admin_context 1 ruling:W8-R44
packages/api/src/shared/with-operation.ts admin_client 1
packages/api/src/storage/import-store.ts admin_client 1 ruling:D-2686
packages/api/src/storage/media-store.ts admin_client 1
packages/api/src/stripe/connect-webhook.ts admin_client 1
packages/api/src/stripe/payment-events-webhook.ts admin_client 1 ruling:W8-R39
packages/api/src/workflows/admin-client.ts admin_client 1
packages/api/src/workflows/functions/check-in-cleanup.ts workflow_admin_wrapper 1 ruling:D-2671-Q13
packages/api/src/workflows/functions/dispatch-recovery-scan.ts workflow_admin_wrapper 1
packages/api/src/workflows/functions/duplicate-scan.ts workflow_admin_wrapper 1 ruling:D-513
packages/api/src/workflows/functions/giving-contract-check.ts workflow_admin_wrapper 1 ruling:W8-R47
packages/api/src/workflows/functions/import-schedule.ts workflow_admin_wrapper 1 ruling:D-2686
packages/api/src/workflows/functions/inbound-email-processing.ts workflow_admin_wrapper 1
packages/api/src/workflows/functions/mail-schedule.ts workflow_admin_wrapper 1 ruling:W8-R42
packages/api/src/workflows/functions/money-schedule.ts workflow_admin_wrapper 1 ruling:W8-R40
packages/api/src/workflows/functions/receipt-file-schedule.ts workflow_admin_wrapper 1 ruling:W8-R43
packages/api/src/workflows/functions/settlement-schedule.ts workflow_admin_wrapper 1 ruling:W8-R46
packages/api/src/workflows/functions/website-recheck.ts workflow_admin_wrapper 1 ruling:D-2671-Q3
packages/database/scripts/seed-demo-users.ts service_role_key 2
packages/env/src/schema.ts service_role_key 4
packages/eve-runtime/agent/channels/github.ts admin_client 1
packages/eve-runtime/src/launch/watchdog.ts admin_client 1
packages/eve-runtime/src/monitors/sweep.ts admin_client 1
packages/eve-runtime/src/notifications/sweep.ts admin_client 1
packages/lib/audit/logger.ts admin_client 1
scripts/cms/lib/env.mjs service_role_key 7
scripts/cms/lib/local-data.mjs service_role_key 1
scripts/document-cutover/assess-document-cutover.ts service_role_key 2
scripts/supabase-env-smoke.mjs service_role_key 2
scripts/verify-money-units.ts service_role_key 1
scripts/verify/vercel-production-readiness.mjs service_role_key 2 ruling:D-266-Q2
`;

const RULING_TOKEN_RE = /^ruling:(?:W\d+[a-z]?-R\d+|D-\d+(?:-Q\d+)?)$/;
const COUNT_RE = /^[1-9]\d*$/;

function ceilingRowProblem(fields) {
  if (fields.length < 3 || fields.length > 4) {
    return "expected 3 or 4 fields: <file> <kind> <count> [ruling:<ID>]";
  }

  if (fields.some((field) => field === "" || /\s/.test(field))) {
    return "fields must be separated by single spaces and hold no other whitespace";
  }

  const [, kind, count, token] = fields;

  if (!KINDS.includes(kind)) {
    return `kind must be one of ${KINDS.join(", ")}`;
  }

  if (!COUNT_RE.test(count)) {
    return "count must be a positive integer without a leading zero";
  }

  if (token !== undefined && !RULING_TOKEN_RE.test(token)) {
    return "a fourth field must be ruling:<ID>, <ID> in the form W8-R10 or D-16-Q1";
  }

  return null;
}

export function parseCeilingRows(text) {
  const rows = [];
  const problems = [];
  const seen = new Set();
  let previous = null;

  for (const line of text.replaceAll("\r\n", "\n").split("\n")) {
    if (line === "") {
      continue;
    }

    const fields = line.split(" ");
    const problem = ceilingRowProblem(fields);

    if (problem) {
      problems.push(`CEILING_MALFORMED ${line}: ${problem}`);
      continue;
    }

    const [file, kind, count, token] = fields;
    const key = `${file} ${kind}`;

    if (seen.has(key)) {
      problems.push(`CEILING_DUPLICATE ${key}`);
      continue;
    }

    seen.add(key);

    if (
      previous !== null &&
      Buffer.compare(Buffer.from(key), Buffer.from(previous)) < 0
    ) {
      problems.push(`CEILING_UNSORTED ${key}: after ${previous}`);
    }

    previous = key;
    rows.push({
      file,
      kind,
      count: Number(count),
      ruling: token === undefined ? null : token.slice("ruling:".length),
    });
  }

  return { rows, problems };
}

export const CEILING = new Map(
  parseCeilingRows(CEILING_ROWS).rows.map((row) => [
    `${row.file} ${row.kind}`,
    row.count,
  ]),
);

export function ceilingGrowth(baseRows, headRows) {
  const base = new Map(baseRows.map((row) => [`${row.file} ${row.kind}`, row]));
  const failures = [];

  for (const row of headRows) {
    const key = `${row.file} ${row.kind}`;
    const before = base.get(key);

    if (!before) {
      if (row.ruling === null) {
        failures.push(
          `CEILING_GROWTH ${key}: added at ${row.count} without a ruling token`,
        );
      }
    } else if (
      row.count > before.count &&
      (row.ruling === null || row.ruling === before.ruling)
    ) {
      failures.push(
        `CEILING_GROWTH ${key}: raised from ${before.count} to ${row.count} without a new ruling token`,
      );
    }
  }

  return failures;
}

function importTarget(file, specifier) {
  return specifier.startsWith(".")
    ? path.posix
        .join(path.posix.dirname(file), specifier)
        .replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "")
    : specifier
        .replace(/^@asym\/api\//, "packages/api/src/")
        .replace(/^@asym\/(database|lib)\//, "packages/$1/");
}

function moduleKind(file, specifier) {
  const target = importTarget(file, specifier);

  return MODULES.find((m) => m.file === target || m.alias === target);
}

const memberName = (node) => {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text;
  }

  return ts.isStringLiteralLike(node.argumentExpression)
    ? node.argumentExpression.text
    : null;
};

const propertyKey = (element) => {
  const key = element.propertyName ?? element.name;

  if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) {
    return key.text;
  }

  if (
    ts.isComputedPropertyName(key) &&
    ts.isStringLiteralLike(key.expression)
  ) {
    return key.expression.text;
  }

  return null;
};

const inTypePosition = (node) => {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isTypeNode(n)) {
      return true;
    }
  }

  return false;
};

const unwrap = (node) => {
  let n = node;

  while (
    ts.isAwaitExpression(n.parent) ||
    ts.isParenthesizedExpression(n.parent)
  ) {
    n = n.parent;
  }

  return n;
};

/** Sites and re-exports in one file: { sites: [{ kind, line }], reexports: [{ kind, line }] }. */
export function scanSource(file, text) {
  const sites = [];
  const imports = [];
  const fileImports = [];
  const callerNames = new Set();
  const callerNamespaces = new Set();
  const mediaStoreLocalBindings = new Set();
  let callsCaller = false;
  const reexports = [];
  const reexportTargets = [];
  const importedFrom = new Map();
  const lineAt = (offset) => text.slice(0, offset).split("\n").length;

  for (const match of text.matchAll(KEY_RE)) {
    sites.push({ kind: "service_role_key", line: lineAt(match.index) });
  }

  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const at = (node) => lineAt(node.getStart(source));
  /** local name -> { module, namespace } */
  const bindings = new Map();
  const declarations = new Set();

  const bind = (id, module, namespace) => {
    bindings.set(id.text, { module, namespace });
    declarations.add(id);
  };

  const site = (module, node) =>
    sites.push({ kind: module.kind, line: at(node) });

  const collect = (node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
      const module = moduleKind(file, node.moduleSpecifier.text);
      const clause = node.importClause;
      const named = clause?.namedBindings;

      if (
        !named ||
        clause.name ||
        ts.isNamespaceImport(named) ||
        named.elements.some((s) => !s.isTypeOnly)
      ) {
        const target = importTarget(file, node.moduleSpecifier.text);

        const names =
          !clause || clause.name || !named || ts.isNamespaceImport(named)
            ? null
            : named.elements
                .filter((s) => !s.isTypeOnly)
                .map((s) => (s.propertyName ?? s.name).text);

        fileImports.push({ target, line: at(node), names });

        if (clause?.name) {
          importedFrom.set(clause.name.text, target);
        }

        if (named && ts.isNamespaceImport(named)) {
          importedFrom.set(named.name.text, target);
        } else {
          for (const s of named?.elements ?? []) {
            if (!s.isTypeOnly) {
              importedFrom.set(s.name.text, target);
            }
          }
        }

        if (target !== "packages/api/src/shared/with-operation") {
          imports.push({ target, line: at(node), names });
        } else if (named && ts.isNamespaceImport(named)) {
          callerNamespaces.add(named.name.text);
        } else {
          for (const binding of named?.elements ?? []) {
            if (
              !binding.isTypeOnly &&
              (binding.propertyName ?? binding.name).text === "withOperation"
            ) {
              callerNames.add(binding.name.text);
            }
          }
        }

        if (target === "packages/api/src/storage/media-store" && clause) {
          if (clause.name) {
            mediaStoreLocalBindings.add(clause.name.text);
          }

          if (named && ts.isNamespaceImport(named)) {
            mediaStoreLocalBindings.add(named.name.text);
          } else {
            for (const s of named?.elements ?? []) {
              if (!s.isTypeOnly) {
                mediaStoreLocalBindings.add(s.name.text);
              }
            }
          }
        }
      }

      if (module && clause) {
        if (clause.name) {
          bind(clause.name, module, true);
        }

        if (named && ts.isNamespaceImport(named)) {
          bind(named.name, module, true);
        } else {
          for (const s of named?.elements ?? []) {
            if (
              !s.isTypeOnly &&
              module.names.includes((s.propertyName ?? s.name).text)
            ) {
              bind(s.name, module, false);
            }
          }
        }
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      !node.isTypeOnly
    ) {
      const module = moduleKind(file, node.moduleSpecifier.text);
      const target = importTarget(file, node.moduleSpecifier.text);
      const clause = node.exportClause;

      const hasValueExport =
        !clause ||
        ts.isNamespaceExport(clause) ||
        clause.elements.some((s) => !s.isTypeOnly);

      if (hasValueExport) {
        fileImports.push({ target, line: at(node), names: null });
        reexportTargets.push(target);

        if (target === "packages/api/src/storage/media-store") {
          reexports.push({ kind: "media_store", line: at(node) });
        }
      }

      if (
        module &&
        (!clause ||
          ts.isNamespaceExport(clause) ||
          clause.elements.some(
            (s) =>
              !s.isTypeOnly &&
              module.names.includes((s.propertyName ?? s.name).text),
          ))
      ) {
        reexports.push({ kind: module.kind, line: at(node) });
      }
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      const module = moduleKind(file, node.arguments[0].text);
      const target = importTarget(file, node.arguments[0].text);
      fileImports.push({ target, line: at(node), names: null });

      if (target === "packages/api/src/shared/with-operation") {
        const declaration = unwrap(node).parent;

        if (
          ts.isVariableDeclaration(declaration) &&
          ts.isIdentifier(declaration.name)
        ) {
          callerNamespaces.add(declaration.name.text);
        } else if (
          ts.isVariableDeclaration(declaration) &&
          ts.isObjectBindingPattern(declaration.name)
        ) {
          for (const element of declaration.name.elements) {
            if (
              propertyKey(element) === "withOperation" &&
              ts.isIdentifier(element.name)
            ) {
              callerNames.add(element.name.text);
            }
          }
        } else if (
          (ts.isPropertyAccessExpression(declaration) ||
            ts.isElementAccessExpression(declaration)) &&
          memberName(declaration) === "withOperation"
        ) {
          callsCaller = true;
        }
      } else {
        imports.push({ target, line: at(node), names: null });
      }

      if (target === "packages/api/src/storage/media-store") {
        const declaration = unwrap(node).parent;

        if (
          ts.isVariableDeclaration(declaration) &&
          ts.isIdentifier(declaration.name)
        ) {
          mediaStoreLocalBindings.add(declaration.name.text);
        } else if (
          ts.isVariableDeclaration(declaration) &&
          ts.isObjectBindingPattern(declaration.name)
        ) {
          for (const element of declaration.name.elements) {
            if (ts.isIdentifier(element.name)) {
              mediaStoreLocalBindings.add(element.name.text);
            }
          }
        }
      }

      if (module) {
        const outer = unwrap(node);
        const p = outer.parent;

        if (ts.isVariableDeclaration(p) && p.initializer === outer) {
          if (ts.isIdentifier(p.name)) {
            bind(p.name, module, true);
          } else if (ts.isObjectBindingPattern(p.name)) {
            for (const e of p.name.elements) {
              const key = propertyKey(e);

              if (e.dotDotDotToken && ts.isIdentifier(e.name)) {
                bind(e.name, module, true);
              } else if (key === null || !ts.isIdentifier(e.name)) {
                site(module, e);
              } else if (module.names.includes(key)) {
                bind(e.name, module, false);
              }
            }
          } else {
            site(module, p);
          }
        } else if (
          (ts.isPropertyAccessExpression(p) ||
            ts.isElementAccessExpression(p)) &&
          p.expression === outer
        ) {
          const member = memberName(p);

          if (
            member === null ||
            member === "then" ||
            module.names.includes(member)
          ) {
            site(module, p);
          }
        } else {
          site(module, outer);
        }
      }
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      imports.push({
        target: null,
        line: at(node),
        names: null,
        unresolvedDynamic: true,
      });
    }

    ts.forEachChild(node, collect);
  };

  const withoutParentheses = (expression) =>
    ts.isParenthesizedExpression(expression)
      ? withoutParentheses(expression.expression)
      : expression;

  const isDefaultExported = (identifier) => {
    let parent = identifier.parent;

    while (ts.isParenthesizedExpression(parent)) {
      parent = parent.parent;
    }

    return ts.isExportAssignment(parent);
  };

  const references = (node) => {
    if (ts.isCallExpression(node)) {
      const fn = node.expression;

      if (
        (ts.isIdentifier(fn) && callerNames.has(fn.text)) ||
        ((ts.isPropertyAccessExpression(fn) ||
          ts.isElementAccessExpression(fn)) &&
          ts.isIdentifier(fn.expression) &&
          callerNamespaces.has(fn.expression.text) &&
          memberName(fn) === "withOperation")
      ) {
        callsCaller = true;
      }
    }

    if (
      ts.isExportSpecifier(node) &&
      !node.isTypeOnly &&
      !node.parent.parent.moduleSpecifier &&
      !node.parent.parent.isTypeOnly
    ) {
      const local = (node.propertyName ?? node.name).text;

      if (importedFrom.has(local)) {
        reexportTargets.push(importedFrom.get(local));
      }
    } else if (
      ts.isExportAssignment(node) &&
      ts.isIdentifier(withoutParentheses(node.expression)) &&
      importedFrom.has(withoutParentheses(node.expression).text)
    ) {
      reexportTargets.push(
        importedFrom.get(withoutParentheses(node.expression).text),
      );
    }

    if (
      ts.isIdentifier(node) &&
      mediaStoreLocalBindings.has(node.text) &&
      !declarations.has(node)
    ) {
      const p = node.parent;

      if (ts.isExportSpecifier(p)) {
        const declaration = p.parent.parent;

        if (
          !declaration.moduleSpecifier &&
          !declaration.isTypeOnly &&
          !p.isTypeOnly
        ) {
          reexports.push({ kind: "media_store", line: at(node) });
        }
      } else if (isDefaultExported(node)) {
        reexports.push({ kind: "media_store", line: at(node) });
      }
    }

    if (
      ts.isIdentifier(node) &&
      bindings.has(node.text) &&
      !declarations.has(node)
    ) {
      const { module, namespace } = bindings.get(node.text);
      const p = node.parent;

      const isName =
        ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p)) &&
          p.name === node) ||
        (ts.isBindingElement(p) && p.propertyName === node) ||
        ts.isImportSpecifier(p) ||
        ts.isQualifiedName(p);

      if (ts.isExportSpecifier(p)) {
        const declaration = p.parent.parent;

        if (
          !declaration.moduleSpecifier &&
          !declaration.isTypeOnly &&
          !p.isTypeOnly
        ) {
          reexports.push({ kind: module.kind, line: at(node) });
        }
      } else if (isDefaultExported(node)) {
        reexports.push({ kind: module.kind, line: at(node) });
      } else if (!isName && !inTypePosition(node)) {
        if (!namespace) {
          site(module, node);
        } else if (
          (ts.isPropertyAccessExpression(p) ||
            ts.isElementAccessExpression(p)) &&
          p.expression === node
        ) {
          const member = memberName(p);

          if (member === null || module.names.includes(member)) {
            site(module, p);
          }
        } else {
          site(module, node);
        }
      }
    }

    ts.forEachChild(node, references);
  };

  collect(source);
  references(source);

  return {
    sites,
    reexports,
    callerImports: callsCaller ? imports : [],
    fileImports,
    reexportTargets,
  };
}

/** Tracked source files under the scan roots, repo-relative, minus tests, build output and exempt paths. */
export function listScannedFiles(root = repoRoot) {
  const r = spawnSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...SCAN_ROOTS,
    ],
    { cwd: root, encoding: "utf-8" },
  );

  if (r.status !== 0) {
    throw new Error(`git ls-files failed: ${r.stderr || r.error}`);
  }

  return [...new Set(r.stdout.split("\0"))]
    .filter((f) => SOURCE_RE.test(f) && !isExcluded(f) && !isExempt(f))
    .filter((f) => existsSync(path.join(root, f)))
    .sort();
}

const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const keyedCounts = (items) =>
  new Map(items.map((item) => [`${item.file} ${item.kind}`, item.count]));

const allowlistEntries = (allowlist) =>
  isObject(allowlist) && Array.isArray(allowlist.entries)
    ? allowlist.entries.filter(isObject)
    : [];

export function ceilingRoom({
  baseRows,
  headRows,
  baseAllowlist,
  headAllowlist,
  sites,
}) {
  const baseCeiling = keyedCounts(baseRows);
  const baseListed = keyedCounts(allowlistEntries(baseAllowlist));
  const headListed = keyedCounts(allowlistEntries(headAllowlist));
  const found = new Map();

  for (const site of sites) {
    const key = `${site.file} ${site.kind}`;
    found.set(key, (found.get(key) ?? 0) + 1);
  }

  const failures = [];

  for (const row of headRows) {
    const key = `${row.file} ${row.kind}`;

    const touched =
      baseCeiling.get(key) !== row.count ||
      baseListed.get(key) !== headListed.get(key);

    const count = found.get(key) ?? 0;

    if (touched && row.count > count) {
      failures.push(
        `CEILING_ROOM ${key}: ceiling ${row.count}, ${count ? `${count} found; lower the row to ${count}` : "none found; delete the row"}`,
      );
    }
  }

  return failures;
}

/**
 * Pure evaluator. `found` is [{ file, kind, line }] sites plus [{ file, kind,
 * line }] reexports; `allowlist` is the parsed JSON (or an Error). Returns
 * { ok, failures: string[], totals }. Every failure names the file, the kind
 * and the real file:line of each site of that kind in that file.
 */
export function evaluateServiceRoleClientGate(
  { sites, reexports },
  allowlist,
  ceiling = CEILING,
) {
  const failures = [];
  const byKey = new Map();

  for (const s of sites) {
    const key = `${s.file} ${s.kind}`;
    byKey.set(key, [...(byKey.get(key) ?? []), s.line]);
  }

  const where = (key) => {
    const file = key.split(" ")[0];
    const lines = byKey.get(key) ?? [];

    return lines.length
      ? lines.map((l) => `${file}:${l}`).join(", ")
      : "none left";
  };

  const fail = (code, key, detail) => {
    const [file, kind] = key.split(" ");
    failures.push(`${code} ${kind} ${file}: ${detail} (sites: ${where(key)})`);
  };

  for (const r of reexports) {
    failures.push(
      `REEXPORT ${r.kind} ${r.file}:${r.line}: re-exports a tracked service-role entry point; re-exports are never allowlisted, import it from its defining module instead`,
    );
  }

  const allowed = new Map();

  if (
    allowlist instanceof Error ||
    !isObject(allowlist) ||
    !Array.isArray(allowlist.entries)
  ) {
    failures.push(
      `ALLOWLIST_MALFORMED ${ALLOWLIST_PATH}: ${allowlist instanceof Error ? allowlist.message : "expected an object with an entries array"}`,
    );
  } else {
    for (const [i, entry] of allowlist.entries.entries()) {
      const key = `${entry?.file} ${entry?.kind}`;
      const problems = [];

      if (typeof entry?.file !== "string" || !entry.file) {
        problems.push("missing file");
      }

      if (!KINDS.includes(entry?.kind)) {
        problems.push(`kind must be one of ${KINDS.join(", ")}`);
      }

      if (!Number.isInteger(entry?.count) || entry.count < 1) {
        problems.push("count must be a positive integer");
      }

      if (typeof entry?.reason !== "string" || !entry.reason.trim()) {
        problems.push("reason must not be empty");
      }

      if (allowed.has(key)) {
        problems.push("duplicate (file, kind) entry");
      }

      if (problems.length) {
        fail("ALLOWLIST_MALFORMED", key, `entry ${i}: ${problems.join("; ")}`);
      }

      if (!allowed.has(key)) {
        allowed.set(key, Number.isInteger(entry?.count) ? entry.count : 0);
      }

      const cap = ceiling.get(key);

      if (cap === undefined) {
        fail(
          "ALLOWLIST_GROWTH",
          key,
          "entry is not in the frozen ceiling; the allowlist is shrink-only",
        );
      } else if (entry?.count > cap) {
        fail(
          "ALLOWLIST_GROWTH",
          key,
          `count ${entry.count} is above the frozen ceiling ${cap}; the allowlist is shrink-only`,
        );
      }
    }
  }

  for (const key of [...new Set([...byKey.keys(), ...allowed.keys()])].sort()) {
    const actual = byKey.get(key)?.length ?? 0;
    const listed = allowed.get(key) ?? 0;

    if (actual > listed) {
      fail(
        "NEW_SITE",
        key,
        listed
          ? `${actual} sites, allowlist ${listed}; move the new site behind withTenant (packages/api/src/identity)`
          : `${actual} site(s) in a file the allowlist does not list; use withTenant (packages/api/src/identity)`,
      );
    } else if (actual < listed) {
      fail(
        "STALE",
        key,
        actual
          ? `allowlist ${listed}, ${actual} found; shrink the entry to ${actual}`
          : `allowlist ${listed}, none found; delete the entry`,
      );
    }
  }

  const totals = Object.fromEntries(KINDS.map((k) => [k, 0]));

  for (const s of sites) {
    totals[s.kind] += 1;
  }

  return {
    ok: failures.length === 0,
    failures,
    totals,
    files: new Set(sites.map((s) => s.file)).size,
  };
}

const MEDIA_STORE = "packages/api/src/storage/media-store";
const IMPORT_STORE = "packages/api/src/storage/import-store";
const MAIL_HUB = "packages/api/src/email/sender-secrets";

export const CALLER_PRIVILEGED_IMPORT_EXCEPTIONS = Object.freeze([
  MEDIA_STORE,
  MAIL_HUB,
]);

export const CALLER_GUARD_MODULES = Object.freeze(
  [
    "auth-mail-store",
    "domains",
    "operator-code-ledger",
    "protected-links",
    "record-staff-proof",
    "sign-in-limits",
    "tenant-guard",
  ].map((name) => `packages/api/src/identity/${name}`),
);

export const CALLER_MEDIA_STORE_ALLOWED_EXPORTS = Object.freeze([
  "issueSignedUpload",
  "probeCmsUpload",
  "finalizeMediaUpload",
  "readMediaVariant",
  "uploadEveReplayArtifactObject",
  "removeEveReplayArtifactObject",
  "createEveReplayArtifactSignedUrl",
  "removeExpiredEveReplayArtifactObject",
  "uploadEmailAsset",
  "startPrivateFile",
  "checkPrivateFile",
  "readUploadedPrivateFile",
  "openPrivateFile",
]);

export const CALLER_MAIL_HUB_ALLOWED_EXPORTS = Object.freeze([
  "deliverAuthorizedTestSend",
  "deliverReplyCheck",
  "openReplyCheckLetters",
  "receivingMail",
  "recordVerifiedProviderFacts",
  "tryReplyMailboxCode",
]);

export const CALLER_PRIVILEGED_ALLOWED_EXPORTS = Object.freeze({
  [MEDIA_STORE]: CALLER_MEDIA_STORE_ALLOWED_EXPORTS,
  [MAIL_HUB]: CALLER_MAIL_HUB_ALLOWED_EXPORTS,
  [IMPORT_STORE]: Object.freeze(["signImportUpload"]),
});

const WITH_OPERATION = "packages/api/src/shared/with-operation";

export const CALLER_REVIEWED_FORWARDING_EDGES = Object.freeze([
  Object.freeze({
    from: "packages/api/src/auth/auth-mail",
    to: MAIL_HUB,
    names: Object.freeze(["readSystemTenantSender"]),
    reason:
      "AL-2671 lane A3 (N9): the one forwarder on the base. Auth mail reads the system tenant's sender to send sign-in and invitation mail; any other name, or any new forwarder, is refused.",
  }),
]);

const sameModule = (module, target) =>
  module === target || module === `${target}/index`;

const edgeCarriesReach = (from, { target, names }) => {
  if (!Array.isArray(names) || names.length === 0) {
    return true;
  }

  if (
    sameModule(WITH_OPERATION, target) &&
    names.every((name) => name === "withOperation")
  ) {
    return false;
  }

  return !CALLER_REVIEWED_FORWARDING_EDGES.some(
    (edge) =>
      edge.from === from &&
      sameModule(edge.to, target) &&
      names.every((name) => edge.names.includes(name)),
  );
};

/** Scans `root` and evaluates it against its allowlist. */
export function runServiceRoleClientGate({ root = repoRoot } = {}) {
  const found = { sites: [], reexports: [] };
  const imports = [];
  const moduleEdges = new Map();
  const reexportEdges = new Map();

  for (const file of listScannedFiles(root)) {
    const { sites, reexports, callerImports, fileImports, reexportTargets } =
      scanSource(file, readFileSync(path.join(root, file), "utf-8"));

    for (const s of sites) {
      found.sites.push({ file, ...s });
    }

    for (const r of reexports) {
      found.reexports.push({ file, ...r });
    }

    for (const entry of callerImports) {
      imports.push({ file, ...entry });
    }

    moduleEdges.set(
      file.replace(SOURCE_RE, ""),
      fileImports.map(({ target, names }) => ({ target, names })),
    );
    reexportEdges.set(file.replace(SOURCE_RE, ""), reexportTargets);
  }

  let allowlist;

  try {
    allowlist = JSON.parse(
      readFileSync(path.join(root, ALLOWLIST_PATH), "utf-8"),
    );
  } catch (error) {
    allowlist = new Error(error.message);
  }

  const result = evaluateServiceRoleClientGate(found, allowlist);
  result.failures.push(...parseCeilingRows(CEILING_ROWS).problems);
  const guards = new Set(CALLER_GUARD_MODULES);

  const privileged = new Set(
    found.sites
      .filter((site) => site.kind === "admin_client")
      .map((site) => site.file.replace(SOURCE_RE, ""))
      .filter((mod) => !guards.has(mod)),
  );

  privileged.add("packages/database/supabase/admin");
  const forwardsPrivileged = new Set();

  const handsOnPrivileged = (target) =>
    [target, `${target}/index`].some(
      (mod) => privileged.has(mod) || forwardsPrivileged.has(mod),
    );

  let forwarded = true;

  while (forwarded) {
    forwarded = false;

    for (const [mod, targets] of reexportEdges) {
      if (!mod.startsWith("packages/api/src/") || forwardsPrivileged.has(mod)) {
        continue;
      }

      if (targets.some(handsOnPrivileged)) {
        forwardsPrivileged.add(mod);
        forwarded = true;
      }
    }
  }

  const callerImportExceptions = new Set(CALLER_PRIVILEGED_IMPORT_EXCEPTIONS);

  const reachesPrivileged = new Set([
    ...privileged,
    MEDIA_STORE,
    MAIL_HUB,
    IMPORT_STORE,
  ]);

  const reaches = (target) =>
    reachesPrivileged.has(target) || reachesPrivileged.has(`${target}/index`);

  let grew = true;

  while (grew) {
    grew = false;

    for (const [mod, edges] of moduleEdges) {
      if (reachesPrivileged.has(mod) || guards.has(mod)) {
        continue;
      }

      if (
        edges.some(
          (edge) => edgeCarriesReach(mod, edge) && reaches(edge.target),
        )
      ) {
        reachesPrivileged.add(mod);
        grew = true;
      }
    }
  }

  const privilegedForwarders = new Set(
    [...reachesPrivileged].filter((mod) => !callerImportExceptions.has(mod)),
  );

  for (const { file, target, line, names, unresolvedDynamic } of imports) {
    if (unresolvedDynamic) {
      result.failures.push(
        `CALLER_PRIVILEGED_IMPORT ${file}:${line}: caller operation uses an unresolvable dynamic import or require; use a static specifier so the gate can verify it`,
      );
      continue;
    }

    if (
      callerImportExceptions.has(target) ||
      (file === "packages/api/src/admin/crm/imports/index.ts" &&
        target === IMPORT_STORE)
    ) {
      const allowed = CALLER_PRIVILEGED_ALLOWED_EXPORTS[target];

      const validNamedOnly =
        Array.isArray(names) &&
        names.length > 0 &&
        names.every((name) => allowed.includes(name));

      if (!validNamedOnly) {
        result.failures.push(
          `CALLER_PRIVILEGED_IMPORT ${file}:${line}: caller operation imports disallowed binding from ${target} (allowed named exports: ${allowed.join(", ")})`,
        );
      }

      continue;
    }

    if (
      privileged.has(target) ||
      privileged.has(`${target}/index`) ||
      privilegedForwarders.has(target) ||
      privilegedForwarders.has(`${target}/index`) ||
      forwardsPrivileged.has(target) ||
      forwardsPrivileged.has(`${target}/index`)
    ) {
      result.failures.push(
        `CALLER_PRIVILEGED_IMPORT ${file}:${line}: caller operation imports ${target}, which supplies or forwards a privileged client`,
      );
    }
  }

  return { ...result, ok: !result.failures.length, found, allowlist };
}

const GATE_PATH = "scripts/verify/service-role-client-gate.mjs";
const DEFAULT_CEILING_BASE = "origin/develop";
const PUSHED_REVISION = /^(?!0{40}$)[0-9a-f]{40}$/;
const NEW_BRANCH = /^0{40}$/;

const CEILING_BLOCK_RE =
  /(?:^|\n)(?:export\s+)?const CEILING_ROWS = `([\s\S]*?)`/;

const USAGE =
  "Usage: node scripts/verify/service-role-client-gate.mjs [--base <git ref>] [--require-base]";

const gitAt = (root, args) =>
  spawnSync("git", args, { cwd: root, encoding: "utf-8" });

const gitError = (r) =>
  String(r.stderr || r.error?.message || `git exited ${r.status}`).trim();

const unresolved = (subject, reason) => ({
  base: null,
  failure: `CEILING_BASE_UNRESOLVED ${subject}: ${reason}`,
});

function resolveCeilingBase(root, { requested, pushedFrom, requireBase }) {
  if (requested !== undefined) {
    const r = gitAt(root, ["merge-base", requested, "HEAD"]);

    return r.status === 0
      ? { base: r.stdout.trim(), failure: null }
      : unresolved(requested, `no merge base with HEAD (${gitError(r)})`);
  }

  if (PUSHED_REVISION.test(pushedFrom)) {
    const r = gitAt(root, ["cat-file", "-e", `${pushedFrom}^{commit}`]);

    return r.status === 0
      ? { base: pushedFrom, failure: null }
      : unresolved(
          pushedFrom,
          "the revision before this push is not in this checkout",
        );
  }

  if (pushedFrom && !NEW_BRANCH.test(pushedFrom)) {
    return unresolved(pushedFrom, "not a revision");
  }

  const r = gitAt(root, ["merge-base", DEFAULT_CEILING_BASE, "HEAD"]);
  const base = r.status === 0 ? r.stdout.trim() : null;

  if (pushedFrom) {
    const head = gitAt(root, ["rev-parse", "HEAD"]).stdout.trim();

    return base === null || base === head
      ? unresolved(
          pushedFrom,
          `this push has no revision before it, and ${DEFAULT_CEILING_BASE} gives no earlier revision to compare with`,
        )
      : { base, failure: null };
  }

  if (base !== null) {
    return { base, failure: null };
  }

  return requireBase
    ? unresolved(
        DEFAULT_CEILING_BASE,
        `no merge base with HEAD (${gitError(r)}), and --require-base is set`,
      )
    : { base: null, failure: null };
}

function baseAllowlistAt(root, base) {
  const shown = gitAt(root, ["show", `${base}:${ALLOWLIST_PATH}`]);

  if (shown.status !== 0) {
    return {
      failure: `CEILING_BASE_UNRESOLVED ${base}: cannot read ${ALLOWLIST_PATH} at the base (${gitError(shown)})`,
    };
  }

  try {
    return { allowlist: JSON.parse(shown.stdout) };
  } catch (error) {
    return {
      failure: `CEILING_BASE_UNRESOLVED ${base}: ${ALLOWLIST_PATH} at the base does not parse (${error.message})`,
    };
  }
}

function ceilingFailuresSince(root, base, { found, allowlist }) {
  const shown = gitAt(root, ["show", `${base}:${GATE_PATH}`]);

  if (shown.status !== 0) {
    return [
      `CEILING_BASE_UNRESOLVED ${base}: cannot read ${GATE_PATH} at the base (${gitError(shown)})`,
    ];
  }

  const block = shown.stdout.replaceAll("\r\n", "\n").match(CEILING_BLOCK_RE);

  if (!block) {
    return [
      `CEILING_BASE_UNRESOLVED ${base}: ${GATE_PATH} at the base holds no CEILING_ROWS block`,
    ];
  }

  const parsed = parseCeilingRows(block[1]);

  if (parsed.problems.length) {
    return [
      `CEILING_BASE_UNRESOLVED ${base}: the base ceiling does not parse (${parsed.problems.join("; ")})`,
    ];
  }

  const baseListed = baseAllowlistAt(root, base);

  if (baseListed.failure) {
    return [baseListed.failure];
  }

  const headRows = parseCeilingRows(CEILING_ROWS).rows;

  return [
    ...ceilingGrowth(parsed.rows, headRows),
    ...ceilingRoom({
      baseRows: parsed.rows,
      headRows,
      baseAllowlist: baseListed.allowlist,
      headAllowlist: allowlist,
      sites: found.sites,
    }),
  ];
}

if (invokedDirectly(import.meta.url)) {
  let options;

  try {
    options = parseArgs({
      args: process.argv.slice(2),
      options: {
        base: { type: "string" },
        "require-base": { type: "boolean", default: false },
      },
    }).values;
  } catch (error) {
    console.error(`error: ${error.message}\n${USAGE}`);
    process.exit(1);
  }

  const result = runServiceRoleClientGate();

  const { base, failure } = resolveCeilingBase(repoRoot, {
    requested:
      options.base ?? (process.env.SERVICE_ROLE_CEILING_BASE || undefined),
    pushedFrom: process.env.SERVICE_ROLE_CEILING_PUSHED_FROM ?? "",
    requireBase: options["require-base"],
  });

  if (!failure && base === null) {
    console.log(
      "service-role client gate: no base, so ceiling growth was not checked; ceiling room was checked on every row, and a row with room is reported as a note, not failed",
    );

    for (const line of ceilingRoom({
      baseRows: [],
      headRows: parseCeilingRows(CEILING_ROWS).rows,
      baseAllowlist: null,
      headAllowlist: result.allowlist,
      sites: result.found.sites,
    })) {
      console.log(`note: ${line}`);
    }
  }

  const failures = [...result.failures];

  if (failure) {
    failures.push(failure);
  } else if (base !== null) {
    failures.push(...ceilingFailuresSince(repoRoot, base, result));
  }

  if (failures.length) {
    for (const line of failures) {
      console.error(line);
    }

    console.error(
      `error: service-role client gate failed with ${failures.length} problem(s). See docs/security/tenant-guard.md#ci-gates.`,
    );
    process.exit(1);
  }

  const t = result.totals;
  console.log(
    `PASS: service-role client gate: ${Object.values(t).reduce((a, n) => a + n, 0)} sites in ${result.files} files (${KINDS.map((k) => `${t[k]} ${k}`).join(", ")}), all within the frozen allowlist.`,
  );
}
