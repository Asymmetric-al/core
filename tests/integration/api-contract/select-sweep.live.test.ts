/**
 * #2708: every statically resolvable `.select(...)` in packages/api/src runs
 * through the run's PostgREST against the migrated schema, as service_role
 * with `limit=0`: PostgreSQL still plans the column list and PostgREST still
 * resolves every embed and schema, so no data is needed. A phantom column
 * (23f2bd454), a phantom embed (#2269) or an unexposed schema (#1560) fails
 * here by name.
 */
import path from "node:path";

import { expect, test } from "vitest";

import { createTenantFixture, removeTenantFixture } from "./fixtures";
import { KNOWN_SELECT_DEFECTS } from "./known-defects";
import {
  adminDatabase,
  claimsOfUser,
  describeLive,
  sweepClients,
} from "./live-stack";
import {
  compactSelect as compact,
  triageFailures,
  verifySessionSelects,
} from "./select-failures";
import type {
  SelectFailure as Failure,
  ResolvedSelectSite,
} from "./select-failures";
import { inventorySelects } from "./select-inventory";
import type { SelectSite } from "./select-inventory";
import { SESSION_READ_SELECTS } from "./session-read-selects";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const ROOTS = ["packages/api/src"] as const;

export function formatFailures(failures: readonly Failure[]): string {
  const lines = [
    `${failures.length} select(s) do not match the migrated schema as PostgREST serves it:`,
  ];

  for (const failure of failures) {
    const [site, ...rest] = failure.sites;

    const more = rest.length
      ? ` (also ${rest.map((s) => `${s.file === site.file ? "" : s.file}:${s.line}`).join(", ")})`
      : "";

    const target = site.schema
      ? `schema("${site.schema}").from("${site.table}")`
      : `from("${site.table}")`;

    const select = compact(site.select ?? "");
    lines.push(
      `- ${site.file}:${site.line}${more}`,
      `  ${target}.select("${select.length > 400 ? `${select.slice(0, 400)}…` : select}")`,
      `  ${failure.code}: ${failure.message}${failure.details ? ` (${failure.details})` : ""}`,
    );
  }

  return lines.join("\n");
}

describeLive("packages/api selects against the migrated schema", (stack) => {
  const sites = inventorySelects({ repoRoot, roots: ROOTS });

  const isResolved = (site: SelectSite): site is ResolvedSelectSite =>
    site.table !== null && site.table !== "" && site.select !== null;

  const resolved = sites.filter(isResolved);
  const unresolved = sites.filter((site) => !isResolved(site));

  test("executes every resolvable select through PostgREST without an error", async () => {
    const client = sweepClients(stack, { role: "service_role" });
    const groups = new Map<string, Failure["sites"]>();

    for (const site of resolved) {
      const key = `${site.schema ?? ""}|${site.table}|${compact(site.select)}`;
      const group = groups.get(key);

      if (group) {
        group.push(site);
      } else {
        groups.set(key, [site]);
      }
    }

    const probe = async (c: typeof client, s: ResolvedSelectSite) => {
      const { error } = await c
        .probeRelation(s.schema || null, s.table)
        .select(s.select)
        .limit(0);

      return error
        ? {
            code: error.code ?? "unknown",
            message: error.message,
            details: error.details ?? "",
          }
        : null;
    };

    const serviceFailures: Failure[] = [];
    const queue = [...groups.values()];

    const worker = async () => {
      for (let group = queue.shift(); group; group = queue.shift()) {
        const error = await probe(client, group[0]);

        if (error) {
          serviceFailures.push({ sites: group, ...error });
        }
      }
    };

    await Promise.all(Array.from({ length: 6 }, worker));

    const db = await adminDatabase(stack);
    let fixture: Awaited<ReturnType<typeof createTenantFixture>> | null = null;
    let session: Awaited<ReturnType<typeof verifySessionSelects>>;

    try {
      fixture = await createTenantFixture(db, "Sweep");
      const user = sweepClients(stack, await claimsOfUser(db, fixture.userId));
      session = await verifySessionSelects(
        serviceFailures,
        SESSION_READ_SELECTS,
        (s) => probe(user, s),
      );
    } finally {
      const problems = fixture ? await removeTenantFixture(db, fixture) : [];
      await db.end();
      expect(problems, "fixture cleanup").toEqual([]);
    }

    const { failures } = session;

    console.info(
      [
        `API contract: ${groups.size} distinct selects from ${resolved.length} call sites executed in ${ROOTS.join(", ")}.`,
        `Executed with signed-in token (${session.verified.length}):`,
        ...session.verified.map(([s]) => `  ${s.file}:${s.line} (${s.table})`),
        `Not statically resolvable (${unresolved.length}), so not verified here:`,
        ...unresolved.map((s) => `  ${s.file}:${s.line} ${s.unresolved}`),
      ].join("\n"),
    );
    failures.sort((a, b) =>
      `${a.sites[0].file}:${a.sites[0].line}`.localeCompare(
        `${b.sites[0].file}:${b.sites[0].line}`,
      ),
    );

    const { unexpected, known, stale, ambiguous } = triageFailures(
      failures,
      KNOWN_SELECT_DEFECTS,
    );

    if (known.length > 0) {
      console.info(
        `Known product defects, reported and not yet fixed (known-defects.ts):\n${formatFailures(known.map((k) => k.failure))}`,
      );
    }

    expect(unexpected, formatFailures(unexpected)).toEqual([]);
    expect(
      ambiguous.map(({ entry, failures: matched }) => ({
        entry: `${entry.file} (${entry.table}, ${entry.code}, "${entry.match}", "${entry.message}")`,
        selects: matched.map((f) => `${f.sites[0].line}`),
      })),
      `These known-defects entries match more than one failing select, so they could hide a new one; make "match" specific to the listed select:\n${ambiguous
        .map(({ failures: matched }) => formatFailures(matched))
        .join("\n")}`,
    ).toEqual([]);
    expect(
      stale,
      `These known defects no longer reproduce; delete their entries from tests/integration/api-contract/known-defects.ts:\n${stale
        .map(
          (entry) =>
            `- ${entry.file} (${entry.table}, ${entry.code}, "${entry.match}", "${entry.message}")`,
        )
        .join("\n")}`,
    ).toEqual([]);
    expect(
      session.ambiguous.map(({ entry, failures: matched }) => ({
        entry: `${entry.file} (${entry.table}, "${entry.match}")`,
        selects: matched.map((f) => `${f.sites[0].line}`),
      })),
      "These session-read-selects.ts entries match more than one failing select; narrow `match`.",
    ).toEqual([]);
    expect(
      session.stale,
      `These session-read-selects.ts entries passed as service_role or no longer fail 42501; delete them:\n${session.stale.map((e) => `- ${e.file} (${e.table}, "${e.match}")`).join("\n")}`,
    ).toEqual([]);
  });

  test("serves only the exposed schemas, as the hosted Data API does", async () => {
    const { error } = await sweepClients(stack, { role: "service_role" })
      .probeRelation("authz", "memberships")
      .select("user_id")
      .limit(0);

    expect(error?.code).toBe("PGRST106");
  });
});
