import "./staff-clients";
import { staffRequests } from "./staff-requests";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";
import {
  createRealPhotoPost,
  DELETE,
} from "../../../../../packages/api/src/admin/workers/real-photo";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const WORKER = "00000000-0000-4000-8000-00000000c0c1";
const PARTY = "00000000-0000-4000-8000-00000000d0d1";
const ASSET = "00000000-0000-4000-8000-00000000f0f1";
const USER = "00000000-0000-4000-9000-000000000001";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const STAGED = `/storage/v1/object/upload/sign/cms-media/tmp/${TENANT}/${ASSET}`;

type Dependencies = Parameters<typeof createRealPhotoPost>[0];

const issue = vi.fn<Dependencies["issue"]>();
const finalize = vi.fn<Dependencies["finalize"]>();
const POST = createRealPhotoPost({ issue, finalize });

const row = {
  assignment_id: WORKER,
  party_id: PARTY,
  display_name: "Worker Kestrel",
  public_alias: null,
  security_level: "standard",
  security_level_source: "manual",
  do_not_publish: false,
  has_legal_identity: true,
  has_login: false,
  created_at: "2026-11-26T00:00:00+00:00",
};

type Answer = { data: unknown } | { error: { code: string; message: string } };

const answers = new Map<string, Answer>();
let calls: { name: string; args: JsonObject }[];
let stored: Response;
let staged: number;

const staff = staffRequests("photo-fixture", async (url, request) => {
  if (url.pathname === STAGED && request.method === "PUT") {
    staged += 1;

    return stored;
  }

  const name = url.pathname.slice("/rest/v1/rpc/".length);
  const args = z.record(z.string(), z.json()).parse(await request.json());

  if (name === "check_staff_session") {
    return Response.json({
      state: "active",
      user_id: USER,
      session_id: "session",
      proof: "password",
    });
  }

  const answer = answers.get(name);

  if (!answer) {
    throw new Error(`Unexpected command ${name}`);
  }

  calls.push({ name, args });

  return "error" in answer
    ? Response.json(answer.error, { status: 400 })
    : Response.json(answer.data);
});

function signIn(administrator: boolean) {
  staff.select({
    userId: USER,
    profileId: "00000000-0000-4000-8000-000000000001",
    email: "member@example.org",
    tenantId: TENANT,
    role: "staff",
    staffRole: "member_care",
    isTenantAdmin: administrator,
    assignmentId: "00000000-0000-4000-8000-00000000a0a1",
    revision: "1",
  });
}

beforeEach(() => {
  signIn(true);
  calls = [];
  staged = 0;
  stored = Response.json({ Key: "stored" });
  answers.clear();
  answers.set("worker_records", { data: [row] });
  answers.set("start_worker_real_photo_upload", { data: ASSET });
  answers.set("set_worker_real_photo", {
    data: {
      tenant_id: TENANT,
      party_id: PARTY,
      has_real_photo: true,
      changed: true,
    },
  });
  issue
    .mockReset()
    .mockResolvedValue({ stagingPath: `tmp/${TENANT}/${ASSET}`, token: "t" });
  finalize.mockReset().mockResolvedValue({ id: ASSET });
});

const context = (assignmentId = WORKER) => ({
  params: Promise.resolve({ assignmentId }),
});

const address = `https://admin.example.test/api/admin/workers/${WORKER}/real-photo`;

function send(fields: Record<string, string | File> = {}) {
  const form = new FormData();
  form.set("reason", "New passport photo");
  form.set(
    "file",
    new File([new Uint8Array(PNG)], "Legal Kestrel.png", { type: "image/png" }),
  );

  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }

  return POST(
    new NextRequest(address, {
      method: "POST",
      headers: staff.headers(),
      body: form,
    }),
    context(),
  );
}

const REMOVAL = { reason: "No longer needed" };

const remove = (body: unknown = REMOVAL) =>
  DELETE(
    new NextRequest(address, {
      method: "DELETE",
      headers: { "content-type": "application/json", ...staff.headers() },
      body: JSON.stringify(body),
    }),
    context(),
  );

const code = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");

  return z
    .looseObject({ code: z.string().optional() })
    .parse(await response.json()).code;
};

const names = () => calls.map((call) => call.name);

describe("AL-2687 WP14: setting and removing a worker's real photo", () => {
  it("starts the upload for the worker's Party, finishes it in the private lane, then sets it, and never answers the image's id", async () => {
    const response = await send();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      hasRealPhoto: true,
      changed: true,
    });
    expect(calls).toEqual([
      { name: "worker_records", args: { p_assignment_id: WORKER } },
      {
        name: "start_worker_real_photo_upload",
        args: {
          p_tenant_id: TENANT,
          p_party_id: PARTY,
          p_byte_size: PNG.length,
          p_mime_type: "image/png",
        },
      },
      {
        name: "set_worker_real_photo",
        args: {
          p_tenant_id: TENANT,
          p_party_id: PARTY,
          p_asset_id: ASSET,
          p_reason: "New passport photo",
        },
      },
    ]);
    expect(staged).toBe(1);
    expect(finalize).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ userId: USER, tenantId: TENANT }),
      expect.objectContaining({ assetId: ASSET, lane: "restricted_identity" }),
    );
  });

  it("removes the photo with a reason and no image", async () => {
    answers.set("set_worker_real_photo", {
      data: {
        tenant_id: TENANT,
        party_id: PARTY,
        has_real_photo: false,
        changed: false,
      },
    });
    const response = await remove();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      hasRealPhoto: false,
      changed: false,
    });
    expect(calls.at(-1)).toEqual({
      name: "set_worker_real_photo",
      args: {
        p_tenant_id: TENANT,
        p_party_id: PARTY,
        p_asset_id: null,
        p_reason: "No longer needed",
      },
    });
  });

  it("refuses staff without Restrict publication before any command", async () => {
    signIn(false);

    for (const response of [await send(), await remove()]) {
      expect(response.status).toBe(403);
      await expect(code(response)).resolves.toBe("NOT_PERMITTED");
    }

    expect(calls).toEqual([]);
    expect(issue).not.toHaveBeenCalled();
  });

  it.each([
    ["a blank reason", { reason: " \u200B" }, 400, "REASON_REQUIRED"],
    ["a long reason", { reason: "x".repeat(501) }, 400, "INVALID_INPUT"],
    ["no file", { file: "text" }, 400, "PHOTO_REQUIRED"],
    [
      "a GIF",
      { file: new File(["GIF89a......"], "x.gif", { type: "image/gif" }) },
      415,
      "PHOTO_TYPE",
    ],
    [
      "bytes that are not the named type",
      { file: new File(["<svg></svg>.."], "x.png", { type: "image/png" }) },
      415,
      "PHOTO_TYPE",
    ],
    [
      "a file over 4 MB",
      {
        file: new File([new Uint8Array(4_000_001)], "x.png", {
          type: "image/png",
        }),
      },
      413,
      "PHOTO_TOO_LARGE",
    ],
  ])("refuses %s before any command", async (_what, fields, status, said) => {
    const response = await send(fields);
    expect(response.status).toBe(status);
    await expect(code(response)).resolves.toBe(said);
    expect(calls).toEqual([]);
  });

  it("refuses a removal without a reason", async () => {
    await expect(code(await remove({ reason: " " }))).resolves.toBe(
      "REASON_REQUIRED",
    );
    await expect(
      code(await remove({ reason: "x", assetId: ASSET })),
    ).resolves.toBe("INVALID_INPUT");
    expect(calls).toEqual([]);
  });

  it("says when no private identity is recorded, and uploads nothing", async () => {
    answers.set("start_worker_real_photo_upload", {
      error: { code: "P0002", message: "No private identity for that worker" },
    });
    const response = await send();
    expect(response.status).toBe(404);
    await expect(code(response)).resolves.toBe("NO_IDENTITY");
    expect(issue).not.toHaveBeenCalled();
  });

  it("never sets a photo that was not stored or not accepted", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    stored = Response.json(
      { message: "Internal server error" },
      { status: 500 },
    );
    const lost = await send();
    expect(lost.status).toBe(503);
    await expect(code(lost)).resolves.toBe("PHOTO_NOT_STORED");

    stored = Response.json({ Key: "stored" });
    finalize.mockRejectedValueOnce(new ApiHttpError(415, "bad image"));
    const unreadable = await send();
    expect(unreadable.status).toBe(415);
    await expect(code(unreadable)).resolves.toBe("PHOTO_TYPE");

    stored = Response.json({ Key: "stored" });
    finalize.mockRejectedValueOnce(new ApiHttpError(502, "storage"));
    const failed = await send();
    expect(failed.status).toBe(503);
    await expect(code(failed)).resolves.toBe("PHOTO_NOT_STORED");

    expect(names()).not.toContain("set_worker_real_photo");
    expect(JSON.stringify(error.mock.calls)).not.toContain("Legal Kestrel");
    error.mockRestore();
  });

  it("says the outcome is unknown when the answer to the change is not this worker's", async () => {
    answers.set("set_worker_real_photo", {
      data: {
        tenant_id: TENANT,
        party_id: WORKER,
        has_real_photo: true,
        changed: true,
      },
    });
    await expect(code(await send())).resolves.toBe("OUTCOME_UNKNOWN");
  });
});
