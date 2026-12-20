import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { DONOR_EXEMPT_PATHS } from "../../../../apps/donor/lib/route-policy";
import {
  MISSIONARY_EXEMPT_PATHS,
  STAFF_EXEMPT_PATHS,
} from "../../../../packages/auth/front";
import { admitApiMutation } from "../../../../packages/auth/mutation-admission";

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf-8");
const LEGACY = "/api/webhooks/stripe";

const signedPost = (pathname: string) =>
  new NextRequest(`https://admin.asymmetric.al${pathname}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": "t=1,v1=x",
    },
    body: "{}",
  });

describe("AL-2681 part C-2b: the legacy Stripe webhook, its job and Replay Stripe event are retired (record 1004)", () => {
  it("the three legacy webhook routes, the webhook module, the pledge writer, the raw event store, the replay loader and the job are deleted", () => {
    for (const file of [
      "apps/admin/app/api/webhooks/stripe/route.ts",
      "apps/donor/app/api/webhooks/stripe/route.ts",
      "apps/missionary/app/api/webhooks/stripe/route.ts",
      "packages/api/src/stripe/webhooks.ts",
      "packages/api/src/stripe/recurring.ts",
      "packages/api/src/stripe/event-store.ts",
      "packages/api/src/stripe/replay.ts",
      "packages/api/src/workflows/functions/stripe-event-processing.ts",
      "packages/api/src/workflows/adapters/stripe-events.ts",
      "packages/api/src/admin/contribution-operations/action-handlers/stripe-replay.ts",
    ]) {
      expect(existsSync(path.join(root, file)), file).toBe(false);
    }
  });

  it("the API package exports no legacy webhook and the job server registers no Stripe event job", () => {
    const { exports } = z
      .object({ exports: z.record(z.string(), z.string()) })
      .parse(JSON.parse(read("packages/api/package.json")));

    expect(exports["./stripe/webhooks"]).toBeUndefined();
    expect(read("packages/api/src/workflows/serve.ts")).not.toMatch(
      /stripe-event-processing|stripeEventProcessing|stripeEventRecoveryScan/,
    );
    expect(read("packages/api/src/workflows/events.ts")).not.toMatch(
      /STRIPE_EVENT_PROCESS_EVENT|stripe-event\.process/,
    );
  });

  it("no front door admits the legacy path: no exempt list, no signed route and no dashboard rewrite names it", async () => {
    expect(STAFF_EXEMPT_PATHS).not.toContain(LEGACY);
    expect(MISSIONARY_EXEMPT_PATHS).not.toContain(LEGACY);
    expect(DONOR_EXEMPT_PATHS).not.toContain(LEGACY);

    for (const app of ["admin", "missionary"]) {
      const { rewrites = [] } = z
        .object({
          rewrites: z.array(z.looseObject({ source: z.string() })).optional(),
        })
        .parse(JSON.parse(read(`apps/${app}/vercel.json`)));

      expect(
        rewrites.map((rule) => rule.source),
        app,
      ).not.toContain(LEGACY);
    }

    const legacy = await admitApiMutation(signedPost(LEGACY), LEGACY);
    expect(legacy?.status).toBe(403);

    for (const kept of [
      "/api/webhooks/stripe-connect",
      "/api/webhooks/stripe-payment-events",
    ]) {
      expect(STAFF_EXEMPT_PATHS).toContain(kept);
      await expect(
        admitApiMutation(signedPost(kept), kept),
        kept,
      ).resolves.toBeNull();
    }
  });
});
