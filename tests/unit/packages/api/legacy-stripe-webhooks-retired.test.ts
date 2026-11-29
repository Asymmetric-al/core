import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { DONOR_EXEMPT_PATHS } from "../../../../apps/donor/lib/route-policy";
import { stripeReplayAvailability } from "../../../../packages/api/src/admin/contribution-operations/viewer-action-availability";
import {
  MISSIONARY_EXEMPT_PATHS,
  STAFF_EXEMPT_PATHS,
} from "../../../../packages/auth/front";
import { admitApiMutation } from "../../../../packages/auth/mutation-admission";

const root = process.cwd();
const read = (file: string) => readFileSync(join(root, file), "utf8");
const LEGACY = "/api/webhooks/stripe";
const RETIRED_REPLAY =
  "Stored Stripe events can no longer be replayed here, because the old payment webhook that processed them was retired. Record any change with a contribution correction.";

const signedPost = (path: string) =>
  new NextRequest(`https://admin.asymmetric.al${path}`, {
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
    ])
      expect(existsSync(join(root, file)), file).toBe(false);
  });

  it("the API package exports no legacy webhook and the job server registers no Stripe event job", () => {
    const exports = (
      JSON.parse(read("packages/api/package.json")) as {
        exports: Record<string, string>;
      }
    ).exports;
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
      const { rewrites = [] } = JSON.parse(read(`apps/${app}/vercel.json`)) as {
        rewrites?: Array<{ source: string }>;
      };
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
      expect(await admitApiMutation(signedPost(kept), kept), kept).toBeNull();
    }
  });

  it("Replay Stripe event is never available, and says why in the same words whatever the gift holds", () => {
    for (const [paymentIntentId, chargeId] of [
      ["pi_1", "ch_1"],
      ["pi_1", null],
      [null, null],
    ] as const)
      expect(stripeReplayAvailability(paymentIntentId, chargeId)).toEqual({
        actionType: "stripe_replay",
        available: false,
        blockedReason: RETIRED_REPLAY,
        nextStep: null,
        riskLevel: "high",
      });
  });
});
