import { describe, expect, it } from "vitest";

import {
  CROSS_ORGANIZATION_BY_DESIGN,
  unexpectedCrossOrganizationArguments,
  workerSetupGuidance,
} from "../acceptance/database-guards/foreign-id-workers";

import type { WorkerRoutine } from "../acceptance/database-guards/foreign-id-workers";

describe("service-role worker sweep allowlist and setup guidance", () => {
  it("requires every CROSS_ORGANIZATION_BY_DESIGN entry to state both touches and whyCallerCannotChoose", () => {
    for (const [signature, entry] of CROSS_ORGANIZATION_BY_DESIGN) {
      expect(entry.touches.trim(), `${signature} touches`).not.toBe("");
      expect(
        entry.whyCallerCannotChoose.trim(),
        `${signature} whyCallerCannotChoose`,
      ).not.toBe("");
    }
  });

  it("fails when a function listed in CROSS_ORGANIZATION_BY_DESIGN starts taking an organization or ID argument", () => {
    const withTenantArg: WorkerRoutine = {
      schema: "public",
      name: "due_eve_launch_canaries",
      signature: "public.due_eve_launch_canaries(integer)",
      parameters: [
        { name: "p_limit", type: "integer", optional: false },
        { name: "p_tenant_id", type: "uuid", optional: true },
      ],
    };

    const withRowIdArg: WorkerRoutine = {
      schema: "public",
      name: "claim_import_purge",
      signature: "public.claim_import_purge()",
      parameters: [{ name: "p_batch_id", type: "uuid", optional: false }],
    };

    const withTextIdArg: WorkerRoutine = {
      schema: "public",
      name: "report_import_purge",
      signature: "public.report_import_purge()",
      parameters: [
        { name: "p_organization_id", type: "text", optional: false },
      ],
    };

    const violations = unexpectedCrossOrganizationArguments([
      withTenantArg,
      withRowIdArg,
      withTextIdArg,
    ]);

    expect(violations).toHaveLength(3);
    expect(violations[0]).toContain("public.due_eve_launch_canaries(integer)");
    expect(violations[0]).toContain("p_tenant_id");
    expect(violations[0]).toContain("CROSS_ORGANIZATION_BY_DESIGN");
    expect(violations[1]).toContain("public.claim_import_purge()");
    expect(violations[1]).toContain("p_batch_id");
    expect(violations[2]).toContain("public.report_import_purge()");
    expect(violations[2]).toContain("p_organization_id");
  });

  it("gives a single-sentence instruction naming the file, map, and value to add when a new worker function needs setup", () => {
    const unmappedIdMessage = workerSetupGuidance({
      unmappedIds: ["public.new_worker(uuid) p_job_id"],
      unknownJson: [],
      missingAnchors: [],
      emptyRows: [],
      crossOrgArgumentViolations: [],
      staleEntries: [],
      unexercisedWrites: [],
    });

    expect(unmappedIdMessage).toContain(
      "tests/unit/acceptance/database-guards/foreign-id-workers.ts",
    );
    expect(unmappedIdMessage).toContain("WORKER_NAMED_ROW");
    expect(unmappedIdMessage).toContain("public.new_worker(uuid) p_job_id");

    const missingAnchorMessage = workerSetupGuidance({
      unmappedIds: [],
      unknownJson: [],
      missingAnchors: ["public.new_scan(text)"],
      emptyRows: [],
      crossOrgArgumentViolations: [],
      staleEntries: [],
      unexercisedWrites: [],
    });

    expect(missingAnchorMessage).toContain("WORKER_ANCHOR_OVERRIDES");
    expect(missingAnchorMessage).toContain("CROSS_ORGANIZATION_BY_DESIGN");
    expect(missingAnchorMessage).toContain(
      "tests/unit/acceptance/database-guards/foreign-id-workers.ts",
    );

    const unknownJsonMessage = workerSetupGuidance({
      unmappedIds: [],
      unknownJson: ["public.new_worker(uuid, jsonb) p_payload"],
      missingAnchors: [],
      emptyRows: [],
      crossOrgArgumentViolations: [],
      staleEntries: [],
      unexercisedWrites: [],
    });

    expect(unknownJsonMessage).toContain(
      "tests/unit/acceptance/database-guards/foreign-id-workers.ts",
    );
    expect(unknownJsonMessage).toContain("WORKER_JSON_ANCHOR");
    expect(unknownJsonMessage).toContain("WORKER_JSON_ARGUMENTS");
    expect(unknownJsonMessage).toContain(
      "public.new_worker(uuid, jsonb) p_payload",
    );
  });
});
