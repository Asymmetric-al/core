import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf-8");

describe("AL-2681 part C-2a: the legacy saga writers are retired (records 873, 877, 956, 976)", () => {
  it("POST /api/donations is gone: the route exports GET only, so Next answers any other method 405", async () => {
    const donations = await import("../../../../packages/api/src/donations");
    expect(Object.keys(donations).sort()).toEqual(["GET"]);
    expect(read("apps/donor/app/api/donations/route.ts").trim()).toBe(
      'export { GET } from "@asym/api/donations";',
    );
  });

  it("Mission Control's outbox worker route, the saga writers and the saga recovery job are deleted", () => {
    for (const file of [
      "apps/admin/app/api/donate/outbox/route.ts",
      "packages/api/src/donate/outbox.ts",
      "packages/api/src/donate/saga.ts",
      "packages/api/src/donate/payment-intent.ts",
      "packages/api/src/donate/idempotency.ts",
      "packages/api/src/donate/begin-gift-intake.ts",
      "packages/graphql/gift-intake.ts",
      "packages/api/src/workflows/functions/donation-saga-recovery.ts",
      "packages/api/src/workflows/adapters/donations.ts",
    ]) {
      expect(existsSync(path.join(root, file)), file).toBe(false);
    }
  });

  it("the API package exports none of the retired writers", () => {
    const { exports } = z
      .object({ exports: z.record(z.string(), z.string()) })
      .parse(JSON.parse(read("packages/api/package.json")));

    for (const name of [
      "./donate/outbox",
      "./donate/begin-gift-intake",
      "./donate/idempotency",
    ]) {
      expect(exports[name], name).toBeUndefined();
    }
  });

  it("the job server registers no donation saga recovery function", () => {
    expect(read("packages/api/src/workflows/serve.ts")).not.toMatch(
      /donation-saga-recovery|donationSagaRecovery/,
    );
  });
});
