import { z } from "zod";
import * as sdk from "@sentry/nextjs";
import { afterEach, describe, expect, it } from "vitest";

import {
  captureError,
  captureMessage,
  clearUserContext,
  setUserContext,
} from "../../../../packages/lib/monitoring/sentry";
import { getSentryCompatibilityOptions } from "../../../../packages/lib/monitoring/sentry-policy";

const Sentry = z
  .object({
    init: z.function({ input: [z.unknown()] }),
    flush: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
    close: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
  })
  .parse(sdk);

afterEach(async () => {
  await Sentry.close(1000);
});

describe("shared Sentry capture with a local transport", () => {
  it("links captured errors to the release and tenant without sending to a provider", async () => {
    const envelopes: unknown[] = [];
    Sentry.init({
      ...getSentryCompatibilityOptions(),
      dsn: "https://public@example.invalid/1",
      release: "al-1965-fixture-release",
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope: unknown) => {
          envelopes.push(envelope);

          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    });

    setUserContext("fixture-user", "fixture-tenant", "admin");
    captureError(
      new Error("fixture capture"),
      { requestId: "fixture-request" },
      undefined,
      ["fixture-group"],
    );
    await Sentry.flush(1000);
    clearUserContext();
    captureMessage("fixture info");
    await Sentry.flush(1000);

    const serialized = JSON.stringify(envelopes);
    expect(serialized).toContain("al-1965-fixture-release");
    expect(serialized).toContain("fixture capture");
    expect(serialized).toContain("fixture-request");
    expect(serialized).toContain('"tenant_id":"fixture-tenant"');
    expect(serialized).toContain('"user_role":"admin"');
    expect(serialized).toContain('"fingerprint":["fixture-group"]');

    const events = envelopes.flatMap((envelope) => {
      const [, items] = z
        .tuple([
          z.unknown(),
          z.array(z.tuple([z.object({ type: z.string() }), z.unknown()])),
        ])
        .parse(envelope);

      return items.flatMap(([header, payload]) => {
        if (header.type !== "event") {
          return [];
        }

        return [
          z
            .looseObject({
              user: z.looseObject({ id: z.string().optional() }).optional(),
              exception: z.unknown().optional(),
              message: z.string().optional(),
            })
            .parse(payload),
        ];
      });
    });

    expect(events).toHaveLength(2);
    expect(events[0]?.user).toEqual({ id: "fixture-user" });
    expect(events[1]?.user?.id).toBeUndefined();
    expect(events[1]?.exception).toBeUndefined();
    expect(events[1]?.message).toBe("fixture info");
  });
});
