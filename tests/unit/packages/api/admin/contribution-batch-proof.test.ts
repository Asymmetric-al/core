import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";

test("answers 400 to a refund batch before any proof or write, because the batch API sends receipts only", async () => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
  const proof = vi.fn();
  const write = vi.fn();
  const caller = { ...administrator, staffRole: "development" } as const;

  const transport = vi.fn(
    callerFetch(caller, async (url) => {
      if (url.pathname === "/rest/v1/rpc/check_staff_session") {
        proof();

        return Response.json({
          state: "active",
          user_id: caller.userId,
          session_id: "fixture",
          proof: null,
        });
      }

      write(url.pathname);
      throw new Error("unexpected mutation");
    }),
  );

  vi.stubGlobal("fetch", transport);

  try {
    const { POST } =
      await import("../../../../../packages/api/src/admin/contribution-batches/route");

    const request = new NextRequest(
      "https://admin.example.test/api/admin/contribution-batches",
      {
        method: "POST",
        headers: {
          ...callerHeaders(caller),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          actionType: "refund",
          confirmationToken: "10000000-0000-4000-8000-000000000002",
          reason: "Fixture",
          previewSnapshot: {
            previewId: "fixture",
            totalCount: 1,
            selectionHash: "fixture",
          },
          records: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              stagedGiftId: null,
              payload: {},
            },
          ],
        }),
      },
    );

    const response = await POST(request);

    expect(response.status).toBe(400);
    expect(write).not.toHaveBeenCalled();
    expect(proof).not.toHaveBeenCalled();
    expect(transport.mock.settledResults.map((result) => result.type)).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test("requires each HTTP entry to the contribution action or batch engine to use the refund proof gate, except the batch route, which sends receipts only and reaches no refund or posted-gift change", () => {
  const checked: string[] = [];
  const resendOnly = path.join("admin", "contribution-batches", "route.ts");

  for (const file of readdirSync("packages/api/src", { recursive: true })
    .map(String)
    .filter((name) => name.endsWith("route.ts"))) {
    const source = readFileSync(path.join("packages/api/src", file), "utf-8");

    if (
      !/executeContributionAction|processPersistedContributionBatch|processContributionBatch/.test(
        source,
      )
    ) {
      continue;
    }

    if (file === resendOnly) {
      checked.push(file);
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
          !/\b(?:executeContributionAction|processPersistedContributionBatch|processContributionBatch)\s*\(/.test(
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

  expect(
    readFileSync(path.join("packages/api/src", resendOnly), "utf-8"),
    "the batch route reaches no posted-gift change",
  ).not.toMatch(
    /executePostedBatchItem|apply_posted_gift_item|findPostedGiftId|"refund"/,
  );
  expect(checked).toContain(resendOnly);
  expect(
    checked.length,
    "the single-action entry is gated; the two batch handlers are one resend-only file",
  ).toBeGreaterThanOrEqual(2);
});
