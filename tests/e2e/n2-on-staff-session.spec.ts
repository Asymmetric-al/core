import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  documentScope,
  generation,
  P_EMAIL,
  P_ID,
  proofReady,
  signIn,
  sql,
  TA,
} from "./helpers/n2-on";

test.skip(!proofReady(), "Needs the local path-routing proof stack.");

test.use({ trace: "off" });

const errorPayloadSchema = z.looseObject({
  code: z.string(),
});

function requireAssignment(assignment: string | null): string {
  if (!assignment) {
    throw new Error("Expected document assignment scope");
  }

  return assignment;
}

test("the admitted seed home refuses an unproved export and an expired staff session", async ({
  page,
}) => {
  const start = sql("select clock_timestamp()");
  await signIn(page, P_EMAIL);
  await page.goto("/admin/~development/reports");
  const { assignment } = await documentScope(page);
  expect(assignment).toBeTruthy();
  const path = "/admin/api/admin/crm/reports/export?slice=donors";

  const headers = {
    "x-asym-tenant": TA,
    "x-asym-assignment": requireAssignment(assignment),
    "x-asym-scope-generation": String(generation()),
  };

  const fetchExport = async () => {
    const result = await page.evaluate(
      async ({ targetPath, requestHeaders }) => {
        const response = await fetch(targetPath, {
          headers: requestHeaders,
          cache: "no-store",
          redirect: "manual",
        });

        return {
          status: response.status,
          text: await response.text(),
          cache: response.headers.get("cache-control"),
        };
      },
      { targetPath: path, requestHeaders: headers },
    );

    return {
      status: result.status,
      code: errorPayloadSchema.parse(JSON.parse(result.text)).code,
      cache: result.cache,
    };
  };

  const withoutProof = await fetchExport();
  expect(withoutProof.status).toBe(403);
  expect(withoutProof.code).toBe("FRESH_PROOF_REQUIRED");
  expect(withoutProof.cache).toContain("no-store");
  await page.goto("/icon.svg");
  await page.waitForLoadState("load");
  expect(await page.evaluate(() => document.contentType)).toBe("image/svg+xml");
  const ownSession = `select id from auth.sessions where user_id = '${P_ID}' and created_at >= '${start}'::timestamptz`;
  expect(sql(`select count(*) from (${ownSession}) as created`)).toBe("1");
  sql(
    `update private.staff_sessions set last_seen_at = clock_timestamp() - interval '61 minutes' where session_id in (${ownSession})`,
  );
  const expired = await fetchExport();
  expect(expired.status).toBe(401);
  expect(expired.code).toBe("SESSION_EXPIRED");
  expect(expired.cache).toContain("no-store");
});
