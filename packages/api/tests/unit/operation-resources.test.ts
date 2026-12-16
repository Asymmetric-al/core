import { createAuditLogger } from "@asym/lib/audit/logger";
import { NextRequest, NextResponse } from "next/server";
import { expect, test, vi } from "vitest";

import {
  runWithOperationResources,
  withOperation,
  withPlatformOperation,
} from "../../src/shared/with-operation";
import { callerHeaders, offlineCaller, userId } from "./offline-supabase";

function request() {
  return new NextRequest("https://admin.example.test/api/resources", {
    headers: callerHeaders(),
  });
}

function unavailable(error: string) {
  return {
    createAuditLogger: vi.fn(createAuditLogger),
    getAdminClient: vi.fn(() => ({ client: null, error })),
  };
}

test("concurrent platform operations keep their audit and service clients separate", async () => {
  offlineCaller((url) => {
    expect(url.pathname).toBe("/rest/v1/rpc/platform_operator_session");

    return Response.json({ operator_id: userId });
  });

  const handler = vi.fn(async () => NextResponse.json({ ok: true }));
  const platform = withPlatformOperation(handler, { platformOperator: true });
  const first = unavailable("First offline client");
  const second = unavailable("Second offline client");
  const left = request();
  const right = request();

  const [one, two] = await Promise.all([
    runWithOperationResources(first, () => platform(left)),
    runWithOperationResources(second, () => platform(right)),
  ]);

  expect(one.status).toBe(503);
  expect(two.status).toBe(503);
  await expect(one.json()).resolves.toMatchObject({
    error: "First offline client",
  });
  await expect(two.json()).resolves.toMatchObject({
    error: "Second offline client",
  });
  expect(first.createAuditLogger).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ userId }),
    left,
  );
  expect(second.createAuditLogger).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ userId }),
    right,
  );

  const outside = await platform(request());

  expect(outside.status).toBe(503);
  await expect(outside.json()).resolves.toMatchObject({
    error:
      "Admin endpoints are disabled because SUPABASE_SERVICE_ROLE_KEY is not configured.",
  });
  expect(first.getAdminClient).toHaveBeenCalledOnce();
  expect(second.getAdminClient).toHaveBeenCalledOnce();
  expect(handler).not.toHaveBeenCalled();
});

test("a refused platform request and an admitted caller operation never acquire a service client", async () => {
  offlineCaller((url) => {
    expect(url.pathname).toBe("/rest/v1/rpc/platform_operator_session");

    return Response.json({ operator_id: "different-login" });
  });

  const resources = unavailable("Unexpected service client");
  const handler = vi.fn(async () => NextResponse.json({ ok: true }));
  const platform = withPlatformOperation(handler, { platformOperator: true });
  const caller = withOperation(async () => NextResponse.json({ ok: true }));

  await runWithOperationResources(resources, async () => {
    const refused = await platform(request());

    expect(refused.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
    expect(resources.createAuditLogger).not.toHaveBeenCalled();
    expect(resources.getAdminClient).not.toHaveBeenCalled();

    const allowed = await caller(request());

    expect(allowed.status).toBe(200);
    expect(resources.createAuditLogger).toHaveBeenCalledOnce();
    expect(resources.getAdminClient).not.toHaveBeenCalled();
  });
});
