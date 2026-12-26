import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { workflowChunkEvent } from "../../../../packages/api/src/workflows/events";
import { runServiceRoleClientGate } from "../../../../scripts/verify/service-role-client-gate.mjs";
import {
  importsOf,
  phase30Files,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";

const FOLDER = "packages/api/src/workflows/";
const FUNCTIONS = `${FOLDER}functions/dispatch-recovery-scan.ts`;
const SERVE = `${FOLDER}serve.ts`;
const ROUTE = "apps/admin/app/api/inngest/route.ts";
const MIGRATION = "20270323510000_al2547_chunk_lease.sql";
const INDEX = "20270323511000_al2547_expired_lease_index.sql";

const MODULES = [
  "chunk-job.ts",
  "chunk-jobs.ts",
  "chunk-lease.ts",
  "chunk-recovery.ts",
].map((name) => `${FOLDER}${name}`);

const PRIMITIVE = MODULES.filter((file) => !file.endsWith("chunk-jobs.ts"));

const REALSTACK =
  "tests/unit/acceptance/issue-2547/chunk-lease.realstack.acceptance.test.ts";

const CHUNK_COMMAND =
  /["'`](?:claim_workflow_chunk|renew_workflow_chunk|complete_workflow_chunk|workflow_chunk_leases)["'`]/;

const read = (file: string) => readFileSync(file, "utf-8");
const sources = repositorySources();

const importersOf = (files: Sources, targets: readonly string[]) =>
  [...files]
    .flatMap(([file, text]) =>
      importsOf(text).some((specifier) => {
        const target = resolve(files, file, specifier);

        return target !== undefined && targets.includes(target);
      })
        ? [file]
        : [],
    )
    .toSorted();

const exportTargets = z
  .looseObject({ exports: z.record(z.string(), z.json()) })
  .parse(JSON.parse(read("packages/api/package.json"))).exports;

describe("#2547 the browser cannot continue a chunk", () => {
  it("reaches the driver only from the workflow functions and their endpoint", () => {
    expect(
      importersOf(sources, MODULES).filter((file) => !MODULES.includes(file)),
    ).toEqual([
      "packages/api/src/admin/imports-migration/acting-person.ts",
      "packages/api/src/admin/imports-migration/job-step.ts",
      "packages/api/src/admin/imports-migration/legal-hold-job.ts",
      "packages/api/src/admin/imports-migration/legal-hold-storage.ts",
      "packages/api/src/admin/imports-migration/retention-sweep-job.ts",
      FUNCTIONS,
    ]);
    expect(importersOf(sources, [FUNCTIONS])).toEqual([SERVE]);
    expect(importersOf(sources, [SERVE])).toEqual([ROUTE]);
  });

  it("serves the chunk continuation from the workflow endpoint", () => {
    const [, served = ""] =
      /const functions = \[([^\]]*)\]/.exec(read(SERVE)) ?? [];

    expect(served.split(",").map((name) => name.trim())).toContain(
      "chunkContinuation",
    );
  });

  it("would find a route that imports the driver", () => {
    const route = "apps/admin/app/api/continue/route.ts";

    const files = new Map([
      ...sources,
      [
        route,
        'import { runChunkEvent } from "../../../../../packages/api/src/workflows/chunk-job";',
      ],
    ]);

    expect(importersOf(files, MODULES)).toContain(route);
  });

  it("exports no chunk module from the package", () => {
    expect(JSON.stringify(exportTargets)).not.toMatch(
      /chunk-(?:job|lease|recovery)/,
    );
  });

  it("calls the lease commands from one module", () => {
    expect(
      [...sources]
        .flatMap(([file, text]) => (CHUNK_COMMAND.test(text) ? [file] : []))
        .toSorted(),
    ).toEqual([`${FOLDER}chunk-lease.ts`, `${FOLDER}ledger-client.ts`]);
  });

  it("takes identifiers only, and no batch handle", () => {
    expect(Object.keys(workflowChunkEvent.shape).toSorted()).toEqual([
      "context",
      "dispatchRequestId",
      "schemaVersion",
      "subject",
      "tenantId",
      "workflowName",
    ]);
    expect(
      Object.keys(workflowChunkEvent.shape.context.shape).toSorted(),
    ).toEqual(["actorId", "chunk", "fence", "planRevision"]);

    for (const file of MODULES) {
      expect(sources.get(file), file).not.toMatch(/batch/i);
    }
  });
});

describe("#2547 the primitive belongs to no consumer", () => {
  it("is reusable: it names no import, gift or contribution", () => {
    const { modules } = phase30Files(sources);

    for (const file of PRIMITIVE) {
      expect(modules.has(file), file).toBe(false);
      expect(sources.get(file), file).not.toMatch(
        /imports?-migration|contribution|donation|needs.attention|importing/i,
      );
    }
  });

  it("leaves the batch workers of other domains as they are", () => {
    expect(
      importersOf(sources, MODULES).filter((file) =>
        file.includes("contribution"),
      ),
    ).toEqual([]);
  });

  it("adds no service-role client", () => {
    expect(
      z.looseObject({ ok: z.boolean() }).parse(runServiceRoleClientGate()).ok,
    ).toBe(true);
  });
});

describe("#2547 migrations", () => {
  it.each([MIGRATION, INDEX])("%s names its rollback", (name) => {
    const forward = read(`supabase/migrations/${name}`);

    expect(forward).toContain(`rollback_${name}`);
    expect(read(`supabase/migrations/rollback_${name}`)).not.toBe("");
  });

  it("leaves the work claims alone", () => {
    const code = read(`supabase/migrations/${MIGRATION}`).replaceAll(
      /^--.*$/gm,
      "",
    );

    expect(code).not.toMatch(/workflow_work_claim/);
  });

  it("keeps the leases when a rollback would lose one", () => {
    const rollback = read(`supabase/migrations/rollback_${MIGRATION}`);

    expect(rollback.indexOf("RAISE EXCEPTION 'Chunk leases")).toBeGreaterThan(
      0,
    );
    expect(rollback.indexOf("RAISE EXCEPTION 'Chunk leases")).toBeLessThan(
      rollback.indexOf("DROP TABLE public.workflow_chunk_leases"),
    );
  });
});

describe("#2547 CI", () => {
  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [REALSTACK], {
      TENANT_GUARD_IT_ADMIN_DATABASE_URL: `\${{ env.DATABASE_URL }}`,
    });
  });
});
