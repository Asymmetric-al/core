import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { createAuditLogger } from "@asym/lib/audit/logger";
import {
  offlineCaller,
  callerHeaders,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { z } from "zod";
import { NextRequest } from "next/server";
import { aroundEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as commentPATCH } from "../../../../packages/api/src/admin/comments/comment";
import { POST as emailAssetPOST } from "../../../../packages/api/src/email/assets";
import { readForm } from "../../../../packages/api/src/upload/image";
import {
  ensureJsonBody,
  readJsonBodyOrNull,
} from "../../../../packages/api/src/shared/http-errors";

/*
 * Fix check G1, the second half of F13. The proxy judges a write by its
 * headers alone and forwards one with no type and no framing as empty; over
 * HTTP/2 or HTTP/3 a body needs no length header, so one may still arrive.
 * The shared JSON reader is the second line: it decides by the bytes it
 * reads, and a non-empty body whose media type is not JSON gets 415.
 */
const h = {
  update: vi.fn(),
  admin: vi.fn(() => {
    throw new Error("Unexpected privileged client");
  }),
  session: { rpc: vi.fn() },
};

const url = "https://admin.example.test/api/admin/comments/c-1";
const json = JSON.stringify({ content: "Edited" });

/** A request whose body carries no type: bytes, not a string. */
const write = (method: string, body?: string, type?: string) => {
  const headers = new Headers(callerHeaders());

  if (type) {
    headers.set("content-type", type);
  }

  return new NextRequest(url, {
    method,
    body: body === undefined ? undefined : new TextEncoder().encode(body),
    headers,
  });
};

aroundEach(async (run) => {
  await runWithOperationResources(
    { createAuditLogger, getAdminClient: h.admin },
    run,
  );
});

beforeEach(() => {
  vi.clearAllMocks();
  offlineCaller(
    async (address, request) => {
      const name = z
        .literal("update_admin_post_comment")
        .parse(address.pathname.replace("/rest/v1/rpc/", ""));

      z.literal("POST").parse(request.method);

      const args = z
        .looseObject({ p_content: z.string() })
        .parse(await request.json());

      const result = z
        .object({ data: z.unknown(), error: z.null() })
        .parse(await h.session.rpc(name, args));

      return Response.json(result.data);
    },
    { admin: true },
  );

  return () => {
    if (h.admin.mock.calls.length) {
      throw new Error("Unexpected privileged client");
    }
  };
});

describe("the shared JSON reader", () => {
  // Re-check H3: a body that is not JSON is refused on its first non-empty
  // chunk; the rest of the stream is never pulled.
  it("refuses a large untyped stream after its first chunk", async () => {
    let pulls = 0;

    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;

        if (pulls > 10_000) {
          controller.close();
        } else {
          controller.enqueue(new Uint8Array(1024).fill(123));
        }
      },
    });

    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      body,
      duplex: "half",
    };

    const request = new Request(url, init);

    await expect(ensureJsonBody(request)).rejects.toMatchObject({
      status: 415,
    });
    expect(pulls).toBeLessThanOrEqual(3);
  });

  it.each([
    ["no media type", undefined],
    ["text/plain", "text/plain;charset=UTF-8"],
  ])("refuses a non-empty JSON body with %s: 415", async (_name, type) => {
    await expect(
      ensureJsonBody(write("POST", json, type)),
    ).rejects.toMatchObject({
      status: 415,
      message: "Unsupported mutation content type.",
    });
    await expect(
      readJsonBodyOrNull(write("POST", json, type)),
    ).rejects.toMatchObject({ status: 415 });
  });

  it("reads a JSON body typed as JSON", async () => {
    await expect(
      ensureJsonBody(write("POST", json, "application/json; charset=utf-8")),
    ).resolves.toEqual({ content: "Edited" });
  });

  it.each(["POST", "DELETE"])(
    "treats an empty untyped %s as before: invalid JSON, or no body",
    async (method) => {
      await expect(ensureJsonBody(write(method))).rejects.toMatchObject({
        status: 400,
        message: "Invalid JSON body",
      });
      await expect(readJsonBodyOrNull(write(method))).resolves.toBeNull();
      await expect(readJsonBodyOrNull(write(method, ""))).resolves.toBeNull();
    },
  );
});

describe("readers of multipart bodies need the type themselves", () => {
  const form =
    '--piece\r\nContent-Disposition: form-data; name="file"\r\n\r\nx\r\n--piece--\r\n';

  it("the image upload refuses an untyped body", async () => {
    await expect(readForm(write("POST", form))).rejects.toMatchObject({
      status: 400,
      message: "Invalid form data.",
    });
  });

  it("the email asset upload refuses an untyped body before any storage call", async () => {
    const response = await emailAssetPOST(write("POST", form));

    expect(response.status).toBe(400);

    expect(h.admin).not.toHaveBeenCalled();
  });
});

describe("a handler that reads through the shared reader", () => {
  beforeEach(() => {
    h.session.rpc.mockImplementation(
      async (_name: string, args: { p_content: string }) => {
        h.update(args);

        return { data: { id: "c-1", user_id: null }, error: null };
      },
    );
  });

  const edit = (request: NextRequest) =>
    commentPATCH(request, {
      params: Promise.resolve({ commentId: "c-1" }),
    });

  it("answers an untyped JSON body with 415 and changes nothing (D-18: AL-2677 WP4b Wave 3: the refusal now carries withOperation's request id)", async () => {
    const response = await edit(write("PATCH", json));
    expect(response.status).toBe(415);
    const requestId: unknown = expect.any(String);

    await expect(response.json()).resolves.toEqual({
      error: "Unsupported mutation content type.",
      requestId,
    });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("still applies a typed JSON body (D-18: AL-2677 WP4b Wave 3: the edit is the update_admin_post_comment command)", async () => {
    const response = await edit(write("PATCH", json, "application/json"));
    expect(response.status).toBe(200);
    expect(h.session.rpc).toHaveBeenCalledWith(
      "update_admin_post_comment",
      expect.objectContaining({ p_content: "Edited" }),
    );
  });
});
