import "next/dist/server/node-environment-baseline";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { PublicPageTrail } from "../../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/public-page-trail";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const HOST = "give.hope-mission.example.org";
const trailRequests: string[] = [];
let trailRows: { path: string; title: string }[] = [];

const trailArgs = z.strictObject({
  p_host: z.literal(HOST),
  p_path: z.string(),
});

beforeEach(() => {
  stubSupabasePublicEnv();
  trailRequests.length = 0;
  trailRows = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);

      if (pathname === "/rest/v1/rpc/read_public_page_trail") {
        const args = trailArgs.parse(await request.json());
        trailRequests.push(args.p_path);

        return Response.json(trailRows);
      }

      throw new Error(`Unexpected public fetch: ${request.url}`);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function renderTrail(path: string, currentTitle: string) {
  const stream = await renderToReadableStream(
    <PublicPageTrail host={HOST} path={path} currentTitle={currentTitle} />,
  );

  await stream.allReady;

  return await new Response(stream).text();
}

test("skips the trail read for top-level pages and reflects ancestor renames and withdrawals on nested pages", async () => {
  const topLevelHtml = await renderTrail("/about", "About");
  expect(trailRequests).toEqual([]);
  expect(topLevelHtml).not.toContain('aria-label="Breadcrumb"');

  trailRows = [
    { path: "/who-we-are", title: "Who we are" },
    { path: "/who-we-are/ministry", title: "Ministry" },
  ];

  const nestedHtml = await renderTrail("/who-we-are/ministry/team", "Team");
  expect(trailRequests).toEqual(["/who-we-are/ministry/team"]);
  expect(nestedHtml).toContain('id="release-trail"');
  expect(nestedHtml).toContain('aria-label="Breadcrumb"');
  expect(nestedHtml).toContain('href="/who-we-are"');
  expect(nestedHtml).toContain("Who we are");
  expect(nestedHtml).toContain('href="/who-we-are/ministry"');
  expect(nestedHtml).toContain("Ministry");
  expect(nestedHtml).toContain('aria-current="page"');

  trailRows = [{ path: "/who-we-are", title: "Who we are" }];

  const afterWithdrawalHtml = await renderTrail(
    "/who-we-are/ministry/team",
    "Team",
  );

  expect(afterWithdrawalHtml).toContain('href="/who-we-are"');
  expect(afterWithdrawalHtml).not.toContain('href="/who-we-are/ministry"');
});
