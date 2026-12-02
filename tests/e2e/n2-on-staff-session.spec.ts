import { expect, test } from "@playwright/test";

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
    "x-asym-assignment": assignment!,
    "x-asym-scope-generation": String(generation()),
    referer: page.url(),
  };
  const withoutProof = await page.request.get(path, {
    headers,
    maxRedirects: 0,
  });
  expect(withoutProof.status()).toBe(403);
  expect((await withoutProof.json()).code).toBe("FRESH_PROOF_REQUIRED");
  expect(withoutProof.headers()["cache-control"]).toContain("no-store");
  const ownSession = `select id from auth.sessions where user_id = '${P_ID}' and created_at >= '${start}'::timestamptz`;
  expect(sql(`select count(*) from (${ownSession}) as created`)).toBe("1");
  sql(
    `update private.staff_sessions set last_seen_at = clock_timestamp() - interval '61 minutes' where session_id in (${ownSession})`,
  );
  const expired = await page.request.get(path, { headers, maxRedirects: 0 });
  expect(expired.status()).toBe(401);
  expect(expired.headers()["cache-control"]).toContain("no-store");
});
