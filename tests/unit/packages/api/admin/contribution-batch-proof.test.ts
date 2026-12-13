import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { NextResponse } from "next/server";
import { expect, it, vi } from "vitest";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withPlatformOperation: (handler: unknown) => handler,
}));

const proof = vi.hoisted(() => vi.fn());

vi.mock("../../../../../packages/api/src/identity/require-fresh-proof", () => ({
  requireFreshProof: proof,
}));

it.each(["create", "process"])(
  "requires proof before a human can %s a refund batch",
  async (mode) => {
    const { POST, POST_PROCESS_BATCH, createContributionBatchSelectionHash } =
      await import("../../../../../packages/api/src/admin/contribution-batches/route");

    const auth = {
      tenantId: "tenant_1",
      profileId: "profile_1",
      userId: "user_1",
      role: "admin",
      isAuthenticated: true,
      memberships: membershipsForRole("admin", "tenant_1"),
    };

    const records = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        stagedGiftId: null,
        payload: {},
      },
    ];

    const request = new Request(
      "https://admin.example.test/api/admin/contribution-batches",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          actionType: "refund",
          confirmationToken: "10000000-0000-4000-8000-000000000002",
          reason: "Fixture",
          previewSnapshot: {
            previewId: "fixture",
            totalCount: 1,
            selectionHash: createContributionBatchSelectionHash({
              actionType: "refund",
              records,
            }),
          },
          records,
        }),
      },
    );

    const write = vi.fn(() => {
      throw new Error("unexpected mutation");
    });

    const batch = {
      select() {
        return this;
      },
      eq() {
        return this;
      },
      single: async () => ({
        data: {
          operation: "refund",
          status: "running",
          execution_mode: "background",
          created_by_profile_id: auth.profileId,
        },
        error: null,
      }),
      insert: write,
      update: write,
    };

    const supabaseAdmin = { from: vi.fn(() => batch), rpc: write };

    const refusal = NextResponse.json(
      { code: "FRESH_PROOF_REQUIRED" },
      {
        status: 403,
        headers: {
          "cache-control": "no-store",
          "x-asym-fresh-proof": "required",
        },
      },
    );

    proof.mockReset().mockResolvedValue(refusal);

    const handler = (mode === "create"
      ? POST
      : POST_PROCESS_BATCH) as unknown as (
      context: unknown,
    ) => Promise<Response>;

    const response = await handler({
      auth,
      request,
      requestId: "fixture",
      supabaseAdmin,
      routeContext: { params: { batchId: "fixture" } },
    });

    await expect(response.json()).resolves.toMatchObject({
      code: "FRESH_PROOF_REQUIRED",
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(write).not.toHaveBeenCalled();
    expect(proof).toHaveBeenCalledWith(request, auth);
  },
);

it("requires each HTTP entry to the contribution action or batch engine to use the refund proof gate", () => {
  const checked: string[] = [];

  for (const file of readdirSync("packages/api/src", { recursive: true })
    .map(String)
    .filter((name) => name.endsWith("route.ts"))) {
    const source = readFileSync(path.join("packages/api/src", file), "utf-8");

    if (
      !/executeContributionAction|processPersistedContributionBatch|processContributionBatch|decideContributionCorrectionRequest/.test(
        source,
      )
    ) {
      continue;
    }

    const tree = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
    );

    for (const statement of tree.statements) {
      if (
        !ts.isVariableStatement(statement) ||
        !statement.modifiers?.some(
          (m) => m.kind === ts.SyntaxKind.ExportKeyword,
        )
      ) {
        continue;
      }

      for (const decl of statement.declarationList.declarations) {
        const body = decl.initializer?.getText(tree) ?? "";

        if (
          !/\b(?:executeContributionAction|processPersistedContributionBatch|processContributionBatch|decideContributionCorrectionRequest)\s*\(/.test(
            body,
          )
        ) {
          continue;
        }

        expect(body, `${file} ${decl.name.getText(tree)}`).toContain(
          "requireRefundProof(",
        );
        checked.push(`${file} ${decl.name.getText(tree)}`);
      }
    }
  }

  expect(checked.length).toBeGreaterThanOrEqual(4);
});
