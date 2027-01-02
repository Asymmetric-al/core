// @vitest-environment jsdom

import { File as NodeFile } from "node:buffer";
import { webcrypto } from "node:crypto";
import { clearScopedBrowserStorage } from "@asym/database/document-storage";
import { DocumentScopeProvider } from "@asym/database/document-scope";
import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import {
  containMediaFile,
  deleteMediaFile,
  finishUpload,
  mediaAddress,
  readUploads,
  rememberUpload,
  registerUploadedMedia,
  uploadMediaFile,
} from "../../../../apps/admin/src/cms-ui/web-studio/media/media-upload";
import { DOCUMENT_GONE } from "../../../../apps/admin/src/cms/editor-calls";
import { boundedLists } from "../../../../apps/admin/src/cms/web-studio-api-route";

const scope = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: "00000000-0000-4000-8000-000000000002",
  assignmentId: "00000000-0000-4000-8000-000000000102",
  addressPrefix: "/web-studio",
};

const mediaRequests =
  vi.fn<(path: string, init: RequestInit) => Promise<Response>>();

const ASSET = "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f";

const SIGNED =
  "https://project.supabase.co/storage/v1/object/upload/sign/cms-media/tmp/t/a?token=tok";

const json = (status: number, body: unknown) =>
  Response.json(body, {
    status,
    headers: { "content-type": "application/json" },
  });

const NOBODY = {
  state: "nobody",
  holder: null,
  email: null,
  generation: 0,
  lastActivity: null,
  savedAt: "2026-12-01T08:00:00.000Z",
};

const whoEdits = vi.fn<() => Promise<Response>>();

const documentFetch =
  vi.fn<(address: string, init?: RequestInit) => Promise<Response>>();

const originalUrl = window.location.href;
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  localStorage.clear();
  mediaRequests.mockReset();
  documentFetch.mockReset();
  whoEdits.mockReset().mockImplementation(async () => json(200, NOBODY));
  request.mockReset().mockImplementation((input, init) => {
    const address = z.string().parse(input);

    if (
      address.startsWith("/api/cms/media/status") ||
      input === "/api/cms/media/start" ||
      input === "/api/cms/media/finalize" ||
      input === "/api/cms/media/delete" ||
      input === "/api/cms/media/contain"
    ) {
      if (!init) {
        throw new Error("Missing media request options");
      }

      return mediaRequests(address, init);
    }

    if (address.startsWith("/web-studio/api/web-studio/editing?")) {
      return whoEdits();
    }

    if (
      !address.startsWith("/web-studio/api/media?") &&
      input !== SIGNED &&
      input !== "/web-studio/api/web-studio/media/register" &&
      input !== "/web-studio/api/web-studio/media/remove"
    ) {
      throw new Error("Unexpected media request");
    }

    return documentFetch(address, init);
  });
  vi.stubGlobal("File", NodeFile);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", request);
  window.history.replaceState(null, "", scope.addressPrefix);
  render(createElement(DocumentScopeProvider, { scope, children: null }));
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", originalUrl);
  vi.unstubAllGlobals();
});

function expectScopedMediaRequests() {
  for (const [, init] of mediaRequests.mock.calls) {
    expect(init).toMatchObject({
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
    });
    expect(Object.fromEntries(new Headers(init.headers))).toEqual({
      "content-type": "application/json",
      "x-asym-tenant": scope.tenantId,
      "x-asym-assignment": scope.assignmentId,
    });
  }

  for (const [, init] of documentFetch.mock.calls) {
    const headers = new Headers(init?.headers);
    expect(headers.has("x-asym-tenant")).toBe(false);
    expect(headers.has("x-asym-assignment")).toBe(false);
  }
}

const photo = () =>
  new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], "well.jpg", {
    type: "image/jpeg",
  });

const details = { alt: "A new well", credit: "Field team", folder: null };

function happyPath() {
  mediaRequests.mockImplementation(async (path: string) => {
    if (path === "/api/cms/media/start") {
      return json(201, { assetId: ASSET, signedUrl: SIGNED, token: "tok" });
    }

    if (path === "/api/cms/media/finalize") {
      return json(200, {
        asset: {
          id: ASSET,
          status: "ready",
          since: null,
          next: "library",
          reason: null,
        },
      });
    }

    throw new Error(`unexpected own API call ${path}`);
  });
  documentFetch.mockImplementation(async (input) => {
    const address = input;

    if (address === SIGNED) {
      return new Response(null, { status: 200 });
    }

    if (address === "/web-studio/api/web-studio/media/register") {
      return json(200, { id: ASSET });
    }

    throw new Error(`unexpected document call ${address}`);
  });
}

describe("the media library's upload adapter (WP6 rest, pull request 2, invariants 1 to 3)", () => {
  it("starts and finalizes through ownApiFetch, puts the bytes straight to Storage's signed address, and registers through the document's own fetch", async () => {
    happyPath();
    const file = photo();
    const read = vi.spyOn(file, "arrayBuffer");
    await expect(uploadMediaFile(file, details)).resolves.toEqual({
      ok: true,
      id: ASSET,
    });

    expectScopedMediaRequests();
    expect(mediaRequests.mock.calls.map(([path]) => path)).toEqual([
      "/api/cms/media/start",
      "/api/cms/media/finalize",
    ]);
    const firstCall = mediaRequests.mock.calls[0];
    assert.isDefined(firstCall);
    const startBody = z.string().parse(firstCall[1].body);

    const { operationId, sha256, ...declared } = z
      .looseObject({
        operationId: z.guid(),
        sha256: z.string(),
      })
      .parse(JSON.parse(startBody));

    expect(operationId).toBeTruthy();
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(declared).toEqual({
      details,
      byteSize: 4,
      mimeType: "image/jpeg",
    });
    const secondCall = mediaRequests.mock.calls[1];
    assert.isDefined(secondCall);
    const finalizeBody = z.string().parse(secondCall[1].body);
    expect(JSON.parse(finalizeBody)).toEqual({
      assetId: ASSET,
    });

    const [upload, register] = documentFetch.mock.calls;
    expect(documentFetch.mock.calls.map(([address]) => address)).toEqual([
      SIGNED,
      "/web-studio/api/web-studio/media/register",
    ]);
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      "/api/cms/media/start",
      SIGNED,
      "/api/cms/media/finalize",
      "/web-studio/api/web-studio/media/register",
    ]);
    assert.isDefined(upload);
    assert.isDefined(upload[1]);
    assert.isDefined(register);
    assert.isDefined(register[1]);
    expect(upload[0]).toBe(SIGNED);
    expect(read).toHaveBeenCalledOnce();
    expect(upload[1].method).toBe("PUT");
    expect(upload[1].body).toBe(await read.mock.results[0]?.value);
    expect(new Headers(upload[1].headers).get("content-type")).toBe(
      "image/jpeg",
    );
    expect(register[0]).toBe("/web-studio/api/web-studio/media/register");
    expect(register[1]).toMatchObject({
      method: "POST",
      credentials: "same-origin",
    });
    expect(JSON.parse(z.string().parse(register[1].body))).toEqual({
      assetId: ASSET,
      alt: "A new well",
      credit: "Field team",
      folder: null,
    });

    for (const [address] of documentFetch.mock.calls) {
      expect(address).not.toMatch(/^\/api\//);
    }
  });

  it("uses the document's fetch as it is when the call is made, so Web Studio's wrapper adds the organization's claims", async () => {
    happyPath();

    const wrapped = vi.fn<typeof fetch>((input, init) => request(input, init));

    vi.stubGlobal("fetch", wrapped);
    await uploadMediaFile(photo(), details);
    expect(wrapped.mock.calls.map(([address]) => address)).toContain(
      "/web-studio/api/web-studio/media/register",
    );
  });

  it("shows a start refusal and goes no further: no bytes, no finalize, no record", async () => {
    mediaRequests.mockResolvedValueOnce(
      json(400, {
        error: "byteSize: Too big: expected number to be <=15728640",
      }),
    );
    const outcome = await uploadMediaFile(photo(), details);
    expect(outcome).toMatchObject({ ok: false, stage: "start" });
    expect(mediaRequests).toHaveBeenCalledOnce();
    expect(documentFetch).not.toHaveBeenCalled();
  });

  it("refuses an empty file before making a request", async () => {
    await expect(
      uploadMediaFile(
        new File([], "empty.jpg", { type: "image/jpeg" }),
        details,
      ),
    ).resolves.toMatchObject({
      ok: false,
      stage: "start",
      message: "This file is empty. Choose another image.",
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("removes the remembered upload on sign-out with the other scoped data", () => {
    const id = crypto.randomUUID();
    expect(rememberUpload(id)).toBe(id);
    clearScopedBrowserStorage({ explicitSignOut: true, userId: scope.userId });
    expect(rememberUpload()).toBeNull();
  });

  it.each([
    "well.jpeg",
    "well.JFIF",
    "well.jpe",
    "well.pjpeg",
    "well.pjp",
    "well",
  ])("accepts a JPEG picture that is called %s", async (name) => {
    happyPath();
    const file = new File([photo()], name, { type: "image/jpeg" });

    await expect(uploadMediaFile(file, details)).resolves.toMatchObject({
      ok: true,
    });
  });

  it("refuses a misleading filename before starting a picture", async () => {
    const file = new File(["image"], "photo.png", { type: "image/jpeg" });

    const result = await uploadMediaFile(file, details);
    assert.isFalse(result.ok);
    expect(result.message).toMatch(/file name/);
    expect(result.stage).toBe("start");
    expect(request).not.toHaveBeenCalled();
  });

  it("checks the receipt instead of blaming the connection after the 125 second wait", async () => {
    const stop = new AbortController();

    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(stop.signal);

    mediaRequests.mockImplementationOnce(async () => {
      stop.abort();
      throw new DOMException("Timed out", "TimeoutError");
    });

    try {
      await expect(finishUpload(ASSET, details)).resolves.toMatchObject({
        ok: false,
        stage: "finalize",
        assetId: ASSET,
        checkStatus: true,
        message: "This is taking longer than usual.",
      });
      expect(timeout).toHaveBeenCalledWith(125_000);
      expect(documentFetch).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });

  it("never adds a picture to the library while another attempt is preparing it", async () => {
    happyPath();
    mediaRequests
      .mockResolvedValueOnce(json(201, { assetId: ASSET, signedUrl: SIGNED }))
      .mockResolvedValueOnce(
        json(202, {
          asset: {
            id: ASSET,
            status: "preparing",
            since: new Date().toISOString(),
            reason: null,
            next: "check",
          },
        }),
      );
    const result = await uploadMediaFile(photo(), details);
    assert.isFalse(result.ok);
    expect(result.message).toMatch(/Preparing/);
    expect(result.stage).toBe("finalize");
    expect(documentFetch).toHaveBeenCalledOnce();
  });

  it("refuses a file over the byte limit or of another type before any call", async () => {
    const big = new File([new Uint8Array(15_728_641)], "big.jpg", {
      type: "image/jpeg",
    });

    const large = await uploadMediaFile(big, details);
    expect(large).toMatchObject({
      ok: false,
      stage: "start",
    });
    assert.isFalse(large.ok);
    expect(large.message).toMatch(/15 MB/);
    const gif = new File([new Uint8Array([1])], "x.gif", { type: "image/gif" });
    const unsupported = await uploadMediaFile(gif, details);
    expect(unsupported).toMatchObject({
      ok: false,
      stage: "start",
    });
    assert.isFalse(unsupported.ok);
    expect(unsupported.message).toMatch(/JPEG, PNG or WebP/);
    expect(mediaRequests).not.toHaveBeenCalled();
    expect(documentFetch).not.toHaveBeenCalled();
  });

  it("reuses the same operation after a lost reply and never stores a name, text, digest or upload address", async () => {
    const operationId = crypto.randomUUID();
    const file = photo();
    happyPath();
    mediaRequests.mockRejectedValueOnce(new TypeError("connection lost"));
    await expect(
      uploadMediaFile(file, details, { operationId }),
    ).resolves.toMatchObject({ ok: false, stage: "start" });
    await expect(
      uploadMediaFile(file, details, { operationId }),
    ).resolves.toMatchObject({ ok: true });

    const starts = mediaRequests.mock.calls
      .filter(([path]) => path.endsWith("/start"))
      .map(([, init]) =>
        z.json().parse(JSON.parse(z.string().parse(init.body))),
      );

    expect(starts).toEqual([
      expect.objectContaining({ operationId }),
      expect.objectContaining({ operationId }),
    ]);
    expect(starts[0]).toEqual(starts[1]);
    expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(
      /well|tok|signedUrl|sha256/i,
    );
  });

  it("checks both stores after losing browser state and shows different saved details without a write", async () => {
    const upload = {
      operationId: crypto.randomUUID(),
      assetId: ASSET,
      details,
      byteSize: 4,
      mimeType: "image/jpeg",
      startedAt: new Date().toISOString(),
      resumeUntil: null,
      registered: false,
      status: "ready",
      next: "library",
      reason: null,
    };

    mediaRequests.mockImplementation(async () =>
      json(200, { uploads: [upload] }),
    );
    const saved = { ...details, alt: "Already in the library" };
    documentFetch.mockResolvedValueOnce(
      json(200, { docs: [{ id: ASSET, ...saved }] }),
    );
    await expect(readUploads()).resolves.toMatchObject([
      { assetId: ASSET, status: "conflict", saved, details, next: "library" },
    ]);
    documentFetch.mockResolvedValueOnce(
      json(200, { docs: [{ id: ASSET, ...details }] }),
    );
    await expect(readUploads()).resolves.toMatchObject([
      { status: "added", next: "library", registered: false },
    ]);
    documentFetch.mockResolvedValueOnce(json(200, { docs: [] }));
    await expect(readUploads()).resolves.toMatchObject([
      { assetId: ASSET, status: "ready", next: "library" },
    ]);
    documentFetch.mockResolvedValueOnce(json(503, {}));
    await expect(readUploads()).rejects.toThrow(/check the library/);
    expect(
      mediaRequests.mock.calls.every(
        ([path, init]) =>
          path === "/api/cms/media/status" && init.method === "GET",
      ),
    ).toBe(true);
    expect(
      documentFetch.mock.calls.every(
        ([, init]) => !init?.method || init.method === "GET",
      ),
    ).toBe(true);
  });

  it("checks older pictures without receipts only until it sees them in the library", async () => {
    const older = {
      operationId: null,
      assetId: ASSET,
      details: null,
      byteSize: 4096,
      mimeType: "image/jpeg",
      startedAt: new Date().toISOString(),
      resumeUntil: null,
      registered: false,
      status: "ready",
      next: "library",
      reason: null,
    };

    mediaRequests.mockImplementation(async () =>
      json(200, { uploads: [older] }),
    );
    documentFetch
      .mockResolvedValueOnce(json(200, { docs: [] }))
      .mockImplementation(async () =>
        json(200, { docs: [{ id: ASSET, ...details }] }),
      );
    const seen = new Set<string>();
    await expect(readUploads([], seen)).resolves.toMatchObject([
      { assetId: ASSET },
    ]);
    await expect(readUploads([], seen)).resolves.toEqual([]);
    await expect(readUploads([], seen)).resolves.toEqual([]);
    expect(mediaRequests).toHaveBeenCalledTimes(3);
    expect(documentFetch).toHaveBeenCalledTimes(2);
  });

  it("checks more pictures than one library list may show", async () => {
    const most = budgetLimit("studio.listRows");

    const upload = (operationId: string) => ({
      operationId,
      assetId: crypto.randomUUID(),
      details,
      byteSize: 4096,
      mimeType: "image/jpeg",
      startedAt: new Date().toISOString(),
      resumeUntil: null,
      registered: false,
      status: "ready" as const,
      next: "library" as const,
      reason: null,
    });

    const recent = Array.from({ length: most }, () =>
      upload(crypto.randomUUID()),
    );

    const older = upload(crypto.randomUUID());

    mediaRequests.mockImplementation(async (path) =>
      json(200, { uploads: path.includes("?") ? [older] : recent }),
    );

    const library = boundedLists(async (sent: Request) => {
      const ids = new URL(sent.url).searchParams.get("where[id][in]") ?? "";

      return json(200, {
        docs: ids.split(",").map((id) => ({ id, ...details })),
      });
    });

    documentFetch.mockImplementation((address, init) =>
      library(new Request(new URL(address, "http://localhost"), init), {}),
    );

    const entries = await readUploads([older]);

    expect(entries.map(({ assetId }) => assetId)).toEqual(
      [...recent, older].map(({ assetId }) => assetId),
    );
    expect(new Set(entries.map(({ status }) => status))).toEqual(
      new Set(["added"]),
    );
    expect(documentFetch).toHaveBeenCalledTimes(2);
  });

  it("looks up a lost registration reply by key and accepts later library edits", async () => {
    const operationId = crypto.randomUUID();
    rememberUpload(operationId);
    mediaRequests
      .mockResolvedValueOnce(json(200, { uploads: [] }))
      .mockResolvedValueOnce(
        json(200, {
          uploads: [
            {
              operationId,
              assetId: ASSET,
              details,
              byteSize: 4096,
              mimeType: "image/jpeg",
              startedAt: new Date().toISOString(),
              resumeUntil: null,
              registered: true,
              status: "ready",
              next: "library",
              reason: null,
            },
          ],
        }),
      );
    documentFetch.mockResolvedValueOnce(
      json(200, {
        docs: [{ id: ASSET, ...details, alt: "Edited by a colleague" }],
      }),
    );
    await expect(readUploads()).resolves.toMatchObject([
      { status: "added", next: "none", registered: true },
    ]);
    expect(mediaRequests).toHaveBeenLastCalledWith(
      `/api/cms/media/status?operationId=${operationId}`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("shows the library's text also when it is longer than an upload may declare", async () => {
    const longer = `The well ${"in Kisumu ".repeat(60)}`.trim();

    documentFetch.mockResolvedValueOnce(
      json(409, {
        error: "The saved details are different.",
        original: { ...details, alt: longer },
        requested: details,
      }),
    );

    const result = await registerUploadedMedia(ASSET, details);
    assert.isFalse(result.ok);
    expect(result.message).toContain(longer);
    expect(result.message).toContain("Nothing was replaced");
  });

  it("shows both versions when a different file or new details are sent under the same key", async () => {
    const original = { byteSize: 4, mimeType: "image/jpeg", details };

    mediaRequests.mockResolvedValueOnce(
      json(409, {
        original,
        requested: {
          ...original,
          details: { ...details, alt: "Another well" },
        },
      }),
    );

    const result = await uploadMediaFile(photo(), {
      ...details,
      alt: "Another well",
    });

    assert.isFalse(result.ok);
    expect(result.message).toContain("A new well");
    expect(result.message).toContain("Another well");
    expect(result.message).toContain("KB");
    expect(result.message).not.toContain("bytes");
    expect(result.message).toContain("Nothing was replaced");
    expect(documentFetch).not.toHaveBeenCalled();
  });

  it("does not register an unrelated or unreadable finalize answer", async () => {
    happyPath();
    mediaRequests
      .mockResolvedValueOnce(json(201, { assetId: ASSET, signedUrl: SIGNED }))
      .mockResolvedValueOnce(
        json(200, { asset: { id: scope.tenantId, status: "ready" } }),
      );
    await expect(uploadMediaFile(photo(), details)).resolves.toMatchObject({
      ok: false,
      stage: "finalize",
    });
    expect(documentFetch).toHaveBeenCalledOnce();
  });

  it("stops when Storage refuses the bytes", async () => {
    happyPath();
    documentFetch.mockResolvedValueOnce(new Response(null, { status: 400 }));
    await expect(uploadMediaFile(photo(), details)).resolves.toMatchObject({
      ok: false,
      stage: "upload",
    });
    expect(mediaRequests.mock.calls.map(([path]) => path)).toEqual([
      "/api/cms/media/start",
    ]);
  });

  it("shows finalize's refusal (an image over the pixel limit) and makes no record", async () => {
    happyPath();
    mediaRequests.mockImplementation(async (path: string) =>
      path === "/api/cms/media/start"
        ? json(201, { assetId: ASSET, signedUrl: SIGNED, token: "tok" })
        : json(422, { error: "Image exceeds 25 megapixel limit" }),
    );
    await expect(uploadMediaFile(photo(), details)).resolves.toEqual({
      ok: false,
      stage: "finalize",
      assetId: ASSET,
      message: "Image exceeds 25 megapixel limit",
    });
    expect(documentFetch.mock.calls.map(([address]) => address)).toEqual([
      SIGNED,
    ]);
  });

  it("keeps the asset when registration fails, and a retry only registers again", async () => {
    happyPath();
    documentFetch.mockImplementation(async (input) =>
      input === SIGNED
        ? new Response(null, { status: 200 })
        : json(500, { errors: [{ message: "Something went wrong." }] }),
    );
    await expect(uploadMediaFile(photo(), details)).resolves.toMatchObject({
      ok: false,
      stage: "register",
      assetId: ASSET,
    });
    mediaRequests.mockClear();
    documentFetch.mockReset();
    documentFetch.mockResolvedValueOnce(json(200, { id: ASSET }));
    await expect(registerUploadedMedia(ASSET, details)).resolves.toEqual({
      ok: true,
      id: ASSET,
    });
    expect(mediaRequests).not.toHaveBeenCalled();
    expect(documentFetch.mock.calls.map(([address]) => address)).toEqual([
      "/web-studio/api/web-studio/media/register",
    ]);
  });
});

describe("the media library's delete (WP6 rest, pull request 2, invariant 4)", () => {
  it("does not report containment without confirmation for this asset", async () => {
    mediaRequests.mockResolvedValueOnce(
      json(200, { assetId: scope.tenantId, status: "contained" }),
    );
    await expect(containMediaFile(ASSET, "Wrong photo")).resolves.toMatchObject(
      {
        ok: false,
      },
    );
  });

  it("deletes the stored file on the caller's token, then removes the record through the document's fetch", async () => {
    mediaRequests.mockResolvedValueOnce(
      json(200, { assetId: ASSET, status: "deleted" }),
    );
    documentFetch.mockResolvedValueOnce(json(200, { id: ASSET }));
    await expect(deleteMediaFile(ASSET)).resolves.toEqual({ ok: true });
    expectScopedMediaRequests();
    expect(mediaRequests).toHaveBeenCalledWith(
      "/api/cms/media/delete",
      expect.objectContaining({ method: "POST" }),
    );
    const firstCall1 = documentFetch.mock.calls[0];
    assert.isDefined(firstCall1);
    expect(firstCall1[0]).toBe("/web-studio/api/web-studio/media/remove");
  });

  it("removes the record of a file that was never stored (the fixtures' media)", async () => {
    mediaRequests.mockResolvedValueOnce(
      json(404, { error: "Media asset not found" }),
    );
    documentFetch.mockResolvedValueOnce(json(200, { id: ASSET }));
    await expect(deleteMediaFile(ASSET)).resolves.toEqual({ ok: true });
  });

  it("requires confirmation for this library entry and can finish an already deleted image", async () => {
    mediaRequests.mockImplementation(async () =>
      json(200, { assetId: ASSET, status: "deleted", alreadyDeleted: true }),
    );
    documentFetch
      .mockResolvedValueOnce(json(200, { id: scope.tenantId }))
      .mockResolvedValueOnce(json(200, { id: ASSET }));

    const outcome = await deleteMediaFile(ASSET);

    assert.isFalse(outcome.ok);
    expect(outcome.message).toContain("library");
    expect(outcome.fileDeleted).toBe(true);
    await expect(deleteMediaFile(ASSET)).resolves.toEqual({ ok: true });
    expect(documentFetch).toHaveBeenCalledTimes(2);
  });

  it("stops, removing nothing, when the file's delete is refused, and says so when the record's removal fails", async () => {
    mediaRequests.mockResolvedValueOnce(json(403, { error: "Forbidden" }));
    await expect(deleteMediaFile(ASSET)).resolves.toMatchObject({ ok: false });
    expect(documentFetch).not.toHaveBeenCalled();
    mediaRequests.mockResolvedValueOnce(json(200, { assetId: ASSET }));
    documentFetch.mockResolvedValueOnce(
      json(409, { error: "Delete the stored file first." }),
    );
    await expect(deleteMediaFile(ASSET)).resolves.toEqual({
      ok: false,
      message: "Delete the stored file first.",
    });
  });
});

describe("every stage of an upload or a delete ends in an outcome, even when its request fails or its answer cannot be read (fix round F4)", () => {
  const offline = () => Promise.reject(new TypeError("Failed to fetch"));

  const unreadable = (status: number) =>
    new Response("<html>gateway</html>", {
      status,
      headers: { "content-type": "text/html" },
    });

  const started = () =>
    json(201, { assetId: ASSET, signedUrl: SIGNED, token: "tok" });

  it.each([
    [
      "start's request fails",
      () => mediaRequests.mockImplementation(offline),
      { stage: "start" },
    ],
    [
      "start's answer cannot be read",
      () => mediaRequests.mockResolvedValueOnce(unreadable(201)),
      { stage: "start" },
    ],
    [
      "the signed upload's request fails",
      () => {
        happyPath();
        documentFetch.mockImplementationOnce(offline);
      },
      { stage: "upload", assetId: ASSET },
    ],
    [
      "finalize's request fails",
      () => {
        happyPath();
        mediaRequests.mockImplementation(async (path: string) =>
          path === "/api/cms/media/start" ? started() : await offline(),
        );
      },
      { stage: "finalize", assetId: ASSET },
    ],
    [
      "registration's request fails",
      () => {
        happyPath();
        documentFetch.mockImplementation(async (input) =>
          input === SIGNED
            ? new Response(null, { status: 200 })
            : await offline(),
        );
      },
      { stage: "register", assetId: ASSET },
    ],
    [
      "registration's answer cannot be read",
      () => {
        happyPath();
        documentFetch.mockImplementation(async (input) =>
          input === SIGNED
            ? new Response(null, { status: 200 })
            : unreadable(200),
        );
      },
      { stage: "register", assetId: ASSET },
    ],
  ])("an upload whose %s fails at that stage", async (_label, arrange, at) => {
    arrange();
    const outcome = await uploadMediaFile(photo(), details);
    expect(outcome).toMatchObject({
      ok: false,
      ...at,
    });
    assert.isFalse(outcome.ok);
    expect(outcome.message).toMatch(/\S/);
  });

  it("keeps the asset through a registration retry whose request fails, so the next retry still only registers", async () => {
    documentFetch.mockImplementationOnce(offline);
    await expect(registerUploadedMedia(ASSET, details)).resolves.toMatchObject({
      ok: false,
      stage: "register",
      assetId: ASSET,
    });
    expect(mediaRequests).not.toHaveBeenCalled();
  });

  const NOBODY_SAYS = {
    message: "We couldn’t check who is editing this image. Try again.",
    ok: false,
  };

  it.each([
    ["is lost", offline],
    ["fails", async () => json(503, { error: "Try again shortly." })],
    ["is refused", async () => json(403, { error: "Forbidden" })],
    ["finds no server", async () => unreadable(404)],
    ["gets an answer nobody can read", async () => unreadable(200)],
  ])(
    "a delete whose question who is editing %s sends nothing and says so",
    async (_label, answer) => {
      whoEdits.mockImplementationOnce(answer);
      await expect(deleteMediaFile(ASSET)).resolves.toEqual(NOBODY_SAYS);
      expect(mediaRequests).not.toHaveBeenCalled();
      expect(documentFetch).not.toHaveBeenCalled();
    },
  );

  it("a delete goes on to the file when its entry in the library is gone", async () => {
    whoEdits.mockResolvedValueOnce(json(404, DOCUMENT_GONE));
    mediaRequests.mockResolvedValueOnce(
      json(200, { assetId: ASSET, status: "deleted" }),
    );
    documentFetch.mockResolvedValueOnce(json(200, { id: ASSET }));
    await expect(deleteMediaFile(ASSET)).resolves.toEqual({ ok: true });
    expect(mediaRequests).toHaveBeenCalledOnce();
  });

  it("a delete whose file request fails removes nothing and says so", async () => {
    mediaRequests.mockImplementationOnce(offline);
    const outcome = await deleteMediaFile(ASSET);
    expect(outcome).toMatchObject({
      ok: false,
    });
    assert.isFalse(outcome.ok);
    expect(outcome.message).toMatch(/\S/);
    expect(documentFetch).not.toHaveBeenCalled();
  });

  describe("within the time limit of a save", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const unanswered = () => Promise.withResolvers<Response>().promise;

    const deletedWithin = async (ms: number) => {
      const outcome = deleteMediaFile(ASSET);
      await vi.advanceTimersByTimeAsync(ms);

      return await outcome;
    };

    it("sends nothing when nobody says who is editing", async () => {
      whoEdits.mockImplementationOnce(unanswered);
      await expect(deletedWithin(30_000)).resolves.toEqual(NOBODY_SAYS);
      expect(mediaRequests).not.toHaveBeenCalled();
    });

    it("says that nobody knows yet whether the image was deleted", async () => {
      mediaRequests.mockImplementationOnce(unanswered);
      await expect(deletedWithin(30_000)).resolves.toEqual({
        ok: false,
        isUnknown: true,
        message:
          "We don’t know yet whether the image was deleted. Check your connection, then try again.",
      });
      expect(documentFetch).not.toHaveBeenCalled();
    });

    it("finishes the delete that was carried out without an answer", async () => {
      mediaRequests
        .mockImplementationOnce(unanswered)
        .mockResolvedValueOnce(json(404, { error: "Media asset not found" }));
      documentFetch.mockResolvedValueOnce(json(200, { id: ASSET }));
      await deletedWithin(30_000);
      await expect(deletedWithin(0)).resolves.toEqual({ ok: true });
    });

    it("says that only the entry in the library is left", async () => {
      mediaRequests.mockResolvedValueOnce(
        json(200, { assetId: ASSET, status: "deleted" }),
      );
      documentFetch.mockImplementationOnce(unanswered);
      await expect(deletedWithin(30_000)).resolves.toEqual({
        fileDeleted: true,
        message: "We could not confirm removal from the library. Try again.",
        ok: false,
      });
    });
  });

  it("a delete whose record removal fails says so", async () => {
    mediaRequests.mockResolvedValueOnce(json(200, { assetId: ASSET }));
    documentFetch.mockImplementationOnce(offline);
    const outcome = await deleteMediaFile(ASSET);
    expect(outcome).toMatchObject({
      ok: false,
    });
    assert.isFalse(outcome.ok);
    expect(outcome.message).toMatch(/\S/);
  });
});

describe("nothing the registration will refuse is uploaded first (fix round F8)", () => {
  it.each([
    ["alt text", { ...details, alt: "a".repeat(501) }],
    ["a credit", { ...details, credit: "c".repeat(501) }],
    ["a folder", { ...details, folder: "f".repeat(501) }],
    ["blank alt text", { ...details, alt: "   " }],
  ])("refuses %s over the limit before any call", async (_label, given) => {
    happyPath();
    await expect(uploadMediaFile(photo(), given)).resolves.toMatchObject({
      ok: false,
      stage: "start",
    });
    expect(mediaRequests).not.toHaveBeenCalled();
    expect(documentFetch).not.toHaveBeenCalled();
  });

  it("accepts 500 characters after trimming, as the registration does", async () => {
    happyPath();
    await expect(
      uploadMediaFile(photo(), { ...details, alt: ` ${"a".repeat(500)} ` }),
    ).resolves.toEqual({ ok: true, id: ASSET });
  });
});

describe("media addresses for thumbnails (invariant 5)", () => {
  it("are the signed-in media route's bounded variants, never a storage address", () => {
    expect(mediaAddress(ASSET.toUpperCase(), "w320")).toBe(
      `/api/media/${ASSET}?variant=w320`,
    );
    expect(mediaAddress(ASSET)).toBe(`/api/media/${ASSET}`);
    expect(mediaAddress("../x", "w320")).toBeNull();
  });
});

describe("the adapter parses what it receives at its one boundary (WP7 item zero, #2839 06:00)", () => {
  it.each([
    ["an asset id that is no UUID", { assetId: "../x", signedUrl: SIGNED }],
    ["a signed address that is no URL", { assetId: ASSET, signedUrl: "tok" }],
    ["a missing signed address", { assetId: ASSET }],
  ])(
    "refuses a start answer with %s before any byte is sent",
    async (_label, answer) => {
      mediaRequests.mockResolvedValueOnce(json(201, answer));
      await expect(uploadMediaFile(photo(), details)).resolves.toMatchObject({
        ok: false,
        stage: "start",
      });
      expect(documentFetch).not.toHaveBeenCalled();
    },
  );

  it("refuses a registration answer that names another id, keeping the asset for Try again", async () => {
    documentFetch.mockResolvedValueOnce(json(200, { id: "not-a-uuid" }));
    await expect(registerUploadedMedia(ASSET, details)).resolves.toMatchObject({
      ok: false,
      stage: "register",
      assetId: ASSET,
    });
  });

  it("shows its own sentence for an error answer whose message is blank", async () => {
    mediaRequests.mockResolvedValueOnce(json(400, { error: "   " }));
    const outcome = await uploadMediaFile(photo(), details);
    expect(outcome).toMatchObject({ ok: false, stage: "start" });
    expect(outcome.ok ? "" : outcome.message.trim()).not.toBe("");
  });
});
