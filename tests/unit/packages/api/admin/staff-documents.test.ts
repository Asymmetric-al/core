import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startedStaffDocumentSchema } from "../../../../../packages/api/src/admin/staff-documents/contract";
import {
  GET as download,
  DELETE as remove,
  POST as finish,
} from "../../../../../packages/api/src/admin/staff-documents/document";
import {
  GET as list,
  POST as start,
} from "../../../../../packages/api/src/admin/staff-documents/index";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-files");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
  vi.stubEnv("E2E_AUTH_BYPASS", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const FILE = "22222222-2222-4222-8222-222222222222";
const KEY = `${administrator.tenantId}/${FILE}`;
const PDF = new TextEncoder().encode("%PDF-1.7\nhandbook\n%%EOF\n");
const staff: Caller = { ...administrator, isTenantAdmin: false };

const donor: Caller = {
  ...administrator,
  role: "donor",
  staffRole: null,
  isTenantAdmin: false,
};

const place = {
  file_id: FILE,
  bucket: "private-files",
  object_key: KEY,
};

type Reply = { data: unknown } | { code: string; message: string };

function serve(caller: Caller, replies: Record<string, Reply> = {}) {
  const commands: string[] = [];
  const stored: string[] = [];

  const rpc = async (url: URL) => {
    const name = url.pathname.split("/").at(-1) ?? "";
    commands.push(name);
    const reply = replies[name];

    if (!reply) {
      throw new Error(`Unexpected command ${name}`);
    }

    return "data" in reply
      ? Response.json(reply.data)
      : Response.json(reply, { status: 400 });
  };

  const person = callerFetch(caller, rpc);

  const transport: typeof fetch = async (input, init) => {
    const call = new Request(input, init);

    if (call.headers.get("authorization") !== "Bearer offline-files") {
      return await person(input, init);
    }

    const url = new URL(call.url);

    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      return await rpc(url);
    }

    stored.push(`${call.method} ${url.pathname}`);

    return url.pathname.includes("/upload/sign/")
      ? Response.json({ url: `/object/upload/sign/${KEY}?token=once` })
      : new Response(new Blob([PDF]));
  };

  vi.stubGlobal("fetch", transport);

  return { commands, stored };
}

const at = { params: Promise.resolve({ fileId: FILE }) };

function request(caller: Caller, method = "GET", body?: unknown) {
  const headers = new Headers(callerHeaders(caller));

  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return new NextRequest(
    "https://admin.example.test/api/admin/staff-documents",
    { method, headers, body: JSON.stringify(body) },
  );
}

const upload = {
  fileName: "Handbook.pdf",
  contentType: "application/pdf",
  byteSize: PDF.byteLength,
};

describe("staff documents", () => {
  it("lists what every staff member may read", async () => {
    serve(staff, {
      list_staff_documents: {
        data: [
          {
            file_id: FILE,
            title: "Handbook",
            content_type: "application/pdf",
            byte_size: 24,
            added_at: "2026-12-22T10:00:00+00:00",
          },
        ],
      },
    });

    const response = await list(request(staff));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      documents: [
        {
          fileId: FILE,
          title: "Handbook",
          contentType: "application/pdf",
          byteSize: 24,
          addedAt: "2026-12-22T10:00:00+00:00",
        },
      ],
    });
  });

  it("refuses staff who are not administrators before any command, and a donor everywhere", async () => {
    const asStaff = serve(staff);

    for (const response of [
      await start(request(staff, "POST", upload)),
      await finish(request(staff, "POST", { title: "Handbook" }), at),
      await remove(request(staff, "DELETE"), at),
    ]) {
      expect(response.status).toBe(403);
    }

    expect(asStaff).toEqual({ commands: [], stored: [] });

    const asDonor = serve(donor);

    for (const response of [
      await list(request(donor)),
      await download(request(donor), at),
      await start(request(donor, "POST", upload)),
    ]) {
      expect(response.status).toBe(403);
    }

    expect(asDonor).toEqual({ commands: [], stored: [] });
  });

  it("starts an upload and tells the browser nothing but its id and address", async () => {
    const { commands } = serve(administrator, {
      start_staff_document: { data: place },
    });

    const response = await start(request(administrator, "POST", upload));

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");

    const started = startedStaffDocumentSchema
      .strict()
      .parse(await response.json());

    expect(started.fileId).toBe(FILE);
    expect(started.uploadUrl).toContain("?token=once");
    expect(commands).toEqual(["start_staff_document"]);
  });

  it("adds a document only after its content was checked", async () => {
    const { commands } = serve(administrator, {
      pending_staff_document: {
        data: {
          ...place,
          content_type: "application/pdf",
          byte_size: PDF.byteLength,
          status: "uploading",
        },
      },
      record_checked_file: { data: { checked: true } },
      add_staff_document: { data: { file_id: FILE } },
    });

    const response = await finish(
      request(administrator, "POST", { title: "Handbook" }),
      at,
    );

    expect(response.status).toBe(201);
    expect(commands).toEqual([
      "pending_staff_document",
      "record_checked_file",
      "add_staff_document",
    ]);
  });

  it("does not add a document whose content differs", async () => {
    const { commands } = serve(administrator, {
      pending_staff_document: {
        data: {
          ...place,
          content_type: "image/png",
          byte_size: PDF.byteLength,
          status: "uploading",
        },
      },
      discard_file: { data: { discarded: true } },
    });

    const response = await finish(
      request(administrator, "POST", { title: "Handbook" }),
      at,
    );

    expect(response.status).toBe(422);
    expect(commands).not.toContain("add_staff_document");
  });

  it("downloads through Core and asks the database on that request", async () => {
    const { commands, stored } = serve(staff, {
      open_staff_document: {
        data: {
          ...place,
          file_name: "Handbook.pdf",
          content_type: "application/pdf",
          byte_size: PDF.byteLength,
        },
      },
    });

    const response = await download(request(staff), at);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF);
    expect(commands).toEqual(["open_staff_document"]);
    expect(stored).toEqual([`GET /storage/v1/object/private-files/${KEY}`]);
  });

  it("reads no bytes once the database says no", async () => {
    const { stored } = serve(staff, {
      open_staff_document: { code: "42501", message: "tenant_guard: no" },
    });

    const response = await download(request(staff), at);

    expect(response.status).toBe(403);
    await expect(response.text()).resolves.not.toContain("tenant_guard");
    expect(stored).toEqual([]);
  });

  it("removes a document, and says so when it is still in use", async () => {
    serve(administrator, {
      remove_staff_document: { data: { file_id: FILE } },
    });
    expect((await remove(request(administrator, "DELETE"), at)).status).toBe(
      204,
    );

    serve(administrator, {
      remove_staff_document: { code: "55000", message: "file_in_use" },
    });

    const refused = await remove(request(administrator, "DELETE"), at);

    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({
      code: "file_in_use",
    });
  });

  it.each([
    ["another field", { ...upload, bucket: "media" }],
    ["no size", { fileName: "a.pdf", contentType: "application/pdf" }],
  ])("refuses a request with %s before any command", async (_label, body) => {
    const { commands } = serve(administrator);
    const response = await start(request(administrator, "POST", body));

    expect(response.status).toBe(400);
    expect(commands).toEqual([]);
  });

  it("answers 404 for an address that names no file", async () => {
    const { commands } = serve(staff);

    const response = await download(request(staff), {
      params: Promise.resolve({ fileId: "../../etc" }),
    });

    expect(response.status).toBe(404);
    expect(commands).toEqual([]);
  });
});
