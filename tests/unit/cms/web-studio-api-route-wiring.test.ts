/**
 * Payload's real route modules under `/web-studio/api` refuse a cross-origin
 * write (plan 5.2 and 6.3; AL-2675, WP2b slice C, council C7). The guard is
 * tested on a fake handler in `web-studio-api-route.test.ts`; this file loads
 * the route modules as Next.js does, so a route that lost `sameOriginWrites`
 * fails here, in the unit suite that gates a pull request. The guard answers
 * before Payload runs, so no database is reached.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { OVERRIDE_LOCK_WRITE_MESSAGE } from "../../../apps/admin/src/cms/web-studio-api-route";

vi.mock("@payload-config", () => import("../../../apps/admin/payload.config"));

const ORIGIN = "https://admin.example.org";
const MESSAGE = "Web Studio only accepts changes made from Web Studio itself.";
const OVERRIDE_LOCK_MESSAGE = OVERRIDE_LOCK_WRITE_MESSAGE;

type Handler = (
  request: Request,
  args: { params: Promise<{ slug: string[] }> },
) => Promise<Response>;

const methods: ("PATCH" | "PUT" | "DELETE" | "POST")[] = [
  "PATCH",
  "PUT",
  "DELETE",
  "POST",
];

let rest: Record<(typeof methods)[number], Handler>;

beforeAll(async () => {
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined);
  vi.stubEnv("RESEND_API_KEY", undefined);
  rest =
    await import("../../../apps/admin/app/(payload)/web-studio/api/[...slug]/route");
}, 60_000);

afterAll(() => vi.unstubAllEnvs());

async function expectRefused(response: Response, message = MESSAGE) {
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(response.headers.get("cache-control")).toBe("no-store");
  await expect(response.json()).resolves.toEqual({ errors: [{ message }] });
}

describe("Payload's REST route module under /web-studio/api after WP6 part 2a retires GraphQL and refuses overrideLock", () => {
  it.each(methods)(
    "REST %s from another origin gets 403 and the JSON message",
    async (method) => {
      const response = await rest[method](
        new Request(`${ORIGIN}/web-studio/api/pages/7`, {
          method,
          headers: { origin: "https://evil.example" },
        }),
        { params: Promise.resolve({ slug: ["pages", "7"] }) },
      );

      expect(response.status).toBe(403);
      await expectRefused(response);
    },
  );

  it.each(methods)(
    "same-origin REST %s carrying overrideLock gets 403 before Payload runs",
    async (method) => {
      for (const query of [
        "?overrideLock=true",
        "?overrideLock=",
        "?overrideLock=FALSE",
        "?overrideLock=%20false",
        "?overrideLock=false&overrideLock=true",
        "?overrideLock[0]=true",
        "?[overrideLock]=true",
        "?%5BoverrideLock%5D=true",
        "?%5BoverrideLock]=true",
      ]) {
        const response = await rest[method](
          new Request(`${ORIGIN}/web-studio/api/pages/7${query}`, {
            method,
            headers: { origin: ORIGIN },
          }),
          { params: Promise.resolve({ slug: ["pages", "7"] }) },
        );

        expect(response.status).toBe(403);
        await expectRefused(response, OVERRIDE_LOCK_MESSAGE);
      }
    },
  );
});
