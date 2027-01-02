import { randomUUID } from "node:crypto";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { AuthClient } from "@supabase/supabase-js";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { CommandClient } from "../../../../../packages/api/src/posts/command-client";
import { setLimitForTest } from "../../../../fixtures/cms-capacity";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

import {
  MEDIA_BUCKET,
  MEDIA_MAX_BYTES,
  MEDIA_MAX_PIXELS,
  MEDIA_PURGE_DELAY_DAYS,
  MEDIA_VARIANT_NAMES,
} from "@asym/api/storage/media-constants";
import {
  readPublicMediaVariant,
  runMediaPurgeAndSweep,
} from "@asym/api/storage/media-store";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://storage.invalid");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unit-test");
});

const transportErrors: unknown[] = [];

beforeEach(() => {
  vi.stubGlobal("fetch", async () => {
    const error = new Error("Unexpected media request");
    transportErrors.push(error);
    throw error;
  });
});

afterAll(() => vi.unstubAllEnvs());

async function observeMediaAdmin() {
  vi.resetModules();
  const initialized = vi.spyOn(AuthClient.prototype, "initialize");
  const store = await import("@asym/api/storage/media-store");

  async function expectNoAdminClient() {
    expect(initialized).not.toHaveBeenCalled();
    const { getAdminClient } = await import("@asym/database/supabase/admin");
    const { client } = getAdminClient();
    expect(client).not.toBeNull();
    expect(initialized).toHaveBeenCalledOnce();
    expect(initialized.mock.contexts[0]).toBe(client?.auth);
    initialized.mockRestore();
  }

  return { store, expectNoAdminClient };
}

describe("@asym/api/storage/media-store package surface", () => {
  it("exports media constants and rejects unauthenticated contexts before acquiring the admin client", async () => {
    expect(MEDIA_BUCKET).toBe("cms-media");
    expect(MEDIA_MAX_BYTES).toBe(15_728_640);
    expect(MEDIA_MAX_PIXELS).toBe(25_000_000);
    expect(MEDIA_PURGE_DELAY_DAYS).toBe(35);
    expect(MEDIA_VARIANT_NAMES).toEqual(["w320", "w960", "w1600"]);

    const { store, expectNoAdminClient } = await observeMediaAdmin();
    const { issueSignedUpload, finalizeMediaUpload, readMediaVariant } = store;

    const unauth = {
      userId: null,
      email: null,
      tenantId: null,
      role: null,
      profileId: null,
      isAuthenticated: false,
      memberships: [],
    };

    const assetId = randomUUID();

    await expect(
      // @ts-expect-error AL-2728: signed upload must reject a signed-out caller before admin acquisition.
      issueSignedUpload(unauth, { assetId }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      // @ts-expect-error AL-2728: finalization must reject a signed-out caller before admin acquisition.
      finalizeMediaUpload(unauth, { assetId }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      // @ts-expect-error AL-2728: variant reads must reject a signed-out caller before admin acquisition.
      readMediaVariant(unauth, {
        assetId,
        sessionClient: { rpc: vi.fn<CommandClient["rpc"]>() },
      }),
    ).rejects.toMatchObject({
      status: 401,
    });
    await expectNoAdminClient();
  });
});

describe("AL-2680 WP7 4f part 1: readPublicMediaVariant reads by the tenant admission answered", () => {
  it("refuses a malformed tenant or asset ID with 404 before it acquires the admin client", async () => {
    const { store, expectNoAdminClient } = await observeMediaAdmin();
    const { readPublicMediaVariant: readPublic } = store;

    await expect(
      readPublic("not-a-tenant", { assetId: randomUUID() }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      readPublic(randomUUID(), { assetId: "not-an-asset" }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      readPublic(randomUUID(), {
        assetId: randomUUID(),
        variant: "original",
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expectNoAdminClient();
  });

  it("answers 503 when media storage is unavailable", async () => {
    vi.resetModules();
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);

    const { readPublicMediaVariant: unavailable } =
      await import("@asym/api/storage/media-store");

    await expect(
      unavailable(randomUUID(), { assetId: randomUUID() }),
    ).rejects.toMatchObject({ status: 503 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unit-test");

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected media transport",
    );
  }
});

function installStorageTransport(transport: typeof fetch) {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);

        if (
          new URL(request.url).origin !== "https://storage.invalid" ||
          request.headers.get("authorization") !== "Bearer unit-test"
        ) {
          throw new Error("Unexpected media origin or client");
        }

        return await transport(input, init);
      } catch (error) {
        transportErrors.push(error);
        throw error;
      }
    },
  );
}

describe("media storage responses", () => {
  it("rejects a non-byte chunk after valid bytes and cancels the upstream download", async () => {
    const tenantId = randomUUID();
    const assetId = randomUUID();
    const key = `${tenantId}/${"a".repeat(64)}-w320`;

    const row = {
      id: assetId,
      tenant_id: tenantId,
      status: "ready",
      declared_byte_size: 1,
      declared_mime_type: "image/png",
      mime_type: "image/png",
      content_hash: "a".repeat(64),
      master_key: null,
      variants: {
        w320: {
          key,
          width: 1,
          height: 1,
          byte_size: 1,
          mime_type: "image/png",
        },
      },
      byte_size: 1,
      width: 1,
      height: 1,
      created_by: null,
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
      deleted_at: null,
      purge_after: null,
    };

    const db = strictTableClient({
      media_assets: [{ ...row, tenant_id: randomUUID() }, row],
    });

    const bytes = new Uint8Array([1]);
    const cancel = vi.fn();
    installStorageTransport(async (input, init) => {
      const url = new URL(new Request(input, init).url);

      if (init?.method !== "GET") {
        throw new Error("Unexpected media write");
      }

      if (url.pathname === "/rest/v1/media_assets") {
        const { data } = await db
          .from("media_assets")
          .select("*")
          .eq("id", url.searchParams.get("id")?.slice(3))
          .eq("tenant_id", url.searchParams.get("tenant_id")?.slice(3));

        return Response.json(data);
      }

      if (
        url.pathname !==
          `/storage/v1/object/authenticated/${MEDIA_BUCKET}/${key}` &&
        url.pathname !== `/storage/v1/object/${MEDIA_BUCKET}/${key}`
      ) {
        throw new Error("Unexpected media request");
      }

      return new Response(
        new ReadableStream<Uint8Array | string>({
          start(controller) {
            controller.enqueue(bytes);
            controller.enqueue("not image bytes");
          },
          cancel,
        }),
      );
    });

    const result = await readPublicMediaVariant(tenantId, { assetId });

    if (result.notModified) {
      throw new Error("Expected a media stream");
    }

    const reader = result.stream.getReader();
    await expect(reader.read()).resolves.toEqual({ done: false, value: bytes });
    await expect(reader.read()).rejects.toMatchObject({ status: 502 });
    expect(cancel).toHaveBeenCalledOnce();
  });
});

function purgeTransport(generation: unknown, staging: unknown) {
  const completed: unknown[] = [];
  const finished: unknown[] = [];
  const removed: unknown[] = [];
  installStorageTransport(async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);

    if (
      request.method === "DELETE" &&
      pathname === `/storage/v1/object/${MEDIA_BUCKET}`
    ) {
      removed.push(await request.json());

      return Response.json([]);
    }

    if (
      request.method === "HEAD" &&
      pathname.startsWith(`/storage/v1/object/${MEDIA_BUCKET}/`)
    ) {
      return new Response(null, { status: 404 });
    }

    if (request.method !== "POST") {
      throw new Error(`Unexpected purge method: ${request.method} ${pathname}`);
    }

    switch (pathname) {
      case "/rest/v1/rpc/open_media_purge_run": {
        return Response.json({
          run_id: randomUUID(),
          fencing_token: randomUUID(),
        });
      }

      case "/rest/v1/rpc/fail_abandoned_media_uploads": {
        return Response.json({ abandoned_count: 0 });
      }

      case "/rest/v1/rpc/claim_media_generation_purges": {
        return Response.json(generation);
      }

      case "/rest/v1/rpc/claim_media_staging_sweeps": {
        return Response.json(staging);
      }

      case "/rest/v1/rpc/complete_media_purge_claim": {
        completed.push(await request.json());

        return Response.json({});
      }

      case "/rest/v1/rpc/finish_media_purge_run": {
        finished.push(await request.json());

        return Response.json({});
      }

      default: {
        throw new Error(`Unexpected purge request ${pathname}`);
      }
    }
  });

  return { completed, finished, removed };
}

describe("media purge claim isolation", () => {
  it("fails malformed scopes individually and removes only the valid generation and staging keys", async () => {
    const tenant = randomUUID();
    const asset = randomUUID();
    const hash = "a".repeat(64);
    const key = `${tenant}/${hash}`;
    const stagingKey = `tmp/${tenant}/${asset}`;

    const generation = {
      claim_id: randomUUID(),
      tenant_id: tenant,
      content_hash: hash,
      storage_keys: [key],
      deleted_count: 2,
    };

    const staging = {
      claim_id: randomUUID(),
      tenant_id: tenant,
      asset_id: asset,
      storage_keys: [stagingKey],
    };

    const badGeneration = {
      ...generation,
      claim_id: randomUUID(),
      tenant_id: null,
    };

    const badStaging = { ...staging, claim_id: randomUUID(), asset_id: 7 };

    const calls = purgeTransport(
      { scanned: 2, claims: [badGeneration, generation] },
      { claims: [staging, badStaging] },
    );

    await expect(runMediaPurgeAndSweep()).resolves.toMatchObject({
      scanned: 2,
      purged: 2,
      stagingSwept: 1,
      failedStorageCalls: 2,
    });
    expect(calls.removed).toEqual([
      { prefixes: [key] },
      { prefixes: [stagingKey] },
    ]);
    expect(calls.completed).toMatchObject([
      {
        p_claim_id: badGeneration.claim_id,
        p_outcome: "failed",
        p_failure_code: "invalid_storage_key_prefix",
      },
      {
        p_claim_id: generation.claim_id,
        p_outcome: "purged",
        p_failure_code: null,
      },
      {
        p_claim_id: staging.claim_id,
        p_outcome: "swept",
        p_failure_code: null,
      },
      {
        p_claim_id: badStaging.claim_id,
        p_outcome: "failed",
        p_failure_code: "invalid_storage_key_prefix",
      },
    ]);
    expect(calls.finished).toMatchObject([
      {
        p_status: "completed",
        p_counts: { appProfile: CAPACITY_PROFILE.version },
      },
    ]);
  });

  it("reports an unidentifiable claim as a failed run after processing valid siblings", async () => {
    const tenant = randomUUID();
    const hash = "b".repeat(64);
    const key = `${tenant}/${hash}`;

    const valid = {
      claim_id: randomUUID(),
      tenant_id: tenant,
      content_hash: hash,
      storage_keys: [key],
      deleted_count: 1,
    };

    const calls = purgeTransport({ claims: [null, valid] }, { claims: [] });
    await expect(runMediaPurgeAndSweep()).rejects.toMatchObject({
      status: 500,
    });
    expect(calls.completed).toMatchObject([
      { p_claim_id: valid.claim_id, p_outcome: "purged" },
    ]);
    expect(calls.finished).toMatchObject([
      {
        p_status: "failed",
        p_counts: { purged: 1, appProfile: CAPACITY_PROFILE.version },
      },
    ]);
  });

  it.each(["purge.batchRows", "purge.leaseSeconds"] as const)(
    "opens no run and deletes no file while %s is broken",
    async (name) => {
      const requests = vi.fn<typeof fetch>(async () => Response.json({}));
      vi.stubGlobal("fetch", requests);
      setLimitForTest(name, 0);

      await expect(runMediaPurgeAndSweep()).rejects.toThrow(name);
      expect(requests).not.toHaveBeenCalled();
    },
  );

  it("never completes a run with an unreadable claim list", async () => {
    const calls = purgeTransport({ claims: [] }, { claims: "invalid" });
    await expect(runMediaPurgeAndSweep()).rejects.toMatchObject({
      status: 500,
    });
    expect(calls.finished).toMatchObject([{ p_status: "failed" }]);
  });
});
