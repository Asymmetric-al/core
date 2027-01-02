import { randomUUID } from "node:crypto";

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { AuthenticatedContext } from "@asym/auth/context";
import type { CommandClient } from "../../../../../packages/api/src/posts/command-client";

import { MEDIA_BUCKET } from "@asym/api/storage/media-constants";
import {
  finalizeMediaUpload,
  readMediaVariant,
  readPublicMediaVariant,
  readRestrictedMediaVariant,
} from "@asym/api/storage/media-store";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://storage.invalid");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unit-test");
});

const TENANT = randomUUID();
const USER = randomUUID();
const ASSET = randomUUID();
const HASH = "a".repeat(64);
const KEY = `${TENANT}/${HASH}-w320`;
const BYTES = new Uint8Array([1, 2, 3]);

const auth: AuthenticatedContext = {
  userId: USER,
  email: "staff@example.test",
  tenantId: TENANT,
  role: "admin",
  profileId: randomUUID(),
  isAuthenticated: true,
  memberships: [
    {
      tenantId: TENANT,
      role: "staff",
      staffRole: null,
      isActive: true,
      isTenantAdmin: true,
    },
  ],
  assignment: {
    assignmentId: randomUUID(),
    userId: USER,
    tenantId: TENANT,
    revision: "1",
    membershipRole: "staff",
    staffRole: null,
    isTenantAdmin: true,
  },
};

const photo = {
  id: ASSET,
  tenant_id: TENANT,
  status: "ready",
  declared_byte_size: 3,
  declared_mime_type: "image/webp",
  mime_type: "image/webp",
  content_hash: HASH,
  master_key: `${TENANT}/${HASH}`,
  variants: {
    w320: {
      key: KEY,
      width: 1,
      height: 1,
      byte_size: 3,
      mime_type: "image/webp",
    },
  },
  byte_size: 3,
  width: 1,
  height: 1,
  created_by: USER,
  created_at: "2027-01-01",
  updated_at: "2027-01-01",
  deleted_at: null,
  purge_after: null,
  care_purpose: null,
  restricted_identity_photo: true,
};

type PhotoRow = Omit<typeof photo, "restricted_identity_photo"> & {
  restricted_identity_photo?: boolean;
};

let row: PhotoRow;
const sent: string[] = [];

beforeEach(() => {
  row = photo;
  sent.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { origin, pathname } = new URL(request.url);

      if (
        origin !== "https://storage.invalid" ||
        request.headers.get("authorization") !== "Bearer unit-test" ||
        request.method !== "GET"
      ) {
        throw new Error("Unexpected media request");
      }

      sent.push(pathname);

      return pathname === "/rest/v1/media_assets"
        ? Response.json([row])
        : new Response(BYTES);
    },
  );
});

afterEach(() => vi.unstubAllGlobals());

afterAll(() => vi.unstubAllEnvs());

const answering = (data: unknown, error: { code: string } | null = null) => {
  const rpc = vi.fn<CommandClient["rpc"]>(async () => ({ data, error }));

  return { rpc };
};

const objectReads = () =>
  sent.filter((pathname) => pathname.includes(`/${MEDIA_BUCKET}/`));

describe("AL-2687 WP14: the store keeps a worker's real photo to its own reader and lane", () => {
  it("reads a ready real photo whatever validator the caller holds", async () => {
    const result = await readRestrictedMediaVariant(auth, { assetId: ASSET });
    expect(result).toMatchObject({ byteSize: 3, mimeType: "image/webp" });
    expect(result).not.toHaveProperty("etag");
    await expect(new Response(result.stream).bytes()).resolves.toEqual(BYTES);
  });

  it.each([
    ["an ordinary image", { restricted_identity_photo: false }],
    ["a row without the mark", { restricted_identity_photo: undefined }],
    ["an unfinished photo", { status: "uploading" }],
    ["a deleted photo", { status: "deleted" }],
  ])("refuses %s as a real photo", async (_what, change) => {
    row = { ...photo, ...change };
    await expect(
      readRestrictedMediaVariant(auth, { assetId: ASSET }),
    ).rejects.toMatchObject({ status: 404 });
    expect(objectReads()).toEqual([]);
  });

  it("refuses a real photo to the signed-in and public readers, even for a matching validator", async () => {
    const ifNoneMatch = `"${HASH}-w320"`;
    await expect(
      readMediaVariant(auth, {
        assetId: ASSET,
        ifNoneMatch,
        sessionClient: answering(true),
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      readPublicMediaVariant(TENANT, { assetId: ASSET, ifNoneMatch }),
    ).rejects.toMatchObject({ status: 404 });
    expect(objectReads()).toEqual([]);
  });

  it("finishes a real photo only in its own lane, and nothing else in that lane", async () => {
    const other = answering(true);

    for (const input of [
      { lane: "cms" as const },
      { lane: "care" as const, sessionClient: other },
      { lane: "ministry" as const, sessionClient: other },
      { lane: "donor_avatar" as const, sessionClient: other },
    ]) {
      await expect(
        finalizeMediaUpload(auth, { assetId: ASSET, ...input }),
        input.lane,
      ).rejects.toMatchObject({ status: 404 });
    }

    row = { ...photo, restricted_identity_photo: false };
    await expect(
      finalizeMediaUpload(auth, {
        assetId: ASSET,
        lane: "restricted_identity",
        sessionClient: other,
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(other.rpc).not.toHaveBeenCalled();
    expect(new Set(sent)).toEqual(new Set(["/rest/v1/media_assets"]));
  });

  it("asks the database to admit the finishing", async () => {
    const finish = (sessionClient: CommandClient) =>
      finalizeMediaUpload(auth, {
        assetId: ASSET,
        lane: "restricted_identity",
        sessionClient,
      });

    const admitted = answering(true);
    await expect(finish(admitted)).resolves.toMatchObject({
      id: ASSET,
      status: "ready",
    });
    expect(admitted.rpc).toHaveBeenCalledExactlyOnceWith(
      "admit_restricted_photo_finalize",
      { p_asset_id: ASSET },
    );
    await expect(finish(answering(false))).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      finish(answering(null, { code: "42501" })),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      finish(answering(null, { code: "57014" })),
    ).rejects.toMatchObject({ status: 500 });
  });
});
