// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { renderDocumentScope } from "./scope-fixture";

/**
 * The own-API fetch wrapper (plan 5.2, "Calls from a page to the app's own
 * API carry the tenant too"; WP2b, AL-2675).
 */

const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: "00000000-0000-0000-0000-000000000002",
  assignmentId: "00000000-0000-4000-8000-000000000102",
  addressPrefix: "/00000000-0000-0000-0000-000000000002",
};

async function load() {
  vi.resetModules();

  return await import("../../../../packages/database/own-api");
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function sentHeaders(call = 0): Headers {
  const mockCall = fetchMock.mock.calls[call];
  assert.isDefined(mockCall);

  const headers = mockCall[1]?.headers;
  assert.instanceOf(headers, Headers);

  return headers;
}

describe("ownApiFetch", () => {
  it("sends the document's tenant and assignment on a call to the app's own API", async () => {
    const { ownApiFetch } = await load();
    await renderDocumentScope(SCOPE);

    await ownApiFetch("/api/admin/funds?limit=200", {
      headers: { Accept: "application/json" },
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const firstCall = fetchMock.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).toBe("/api/admin/funds?limit=200");
    const headers = sentHeaders();
    expect(headers.get("x-asym-tenant")).toBe(SCOPE.tenantId);
    expect(headers.get("x-asym-assignment")).toBe(SCOPE.assignmentId);
    expect(headers.get("accept")).toBe("application/json");
  });

  it("replaces any tenant or assignment the caller names with the document's", async () => {
    const { ownApiFetch } = await load();
    await renderDocumentScope(SCOPE);

    await ownApiFetch("/api/posts", {
      method: "POST",
      headers: {
        "x-asym-tenant": "00000000-0000-0000-0000-000000000001",
        "x-asym-assignment": "00000000-0000-4000-8000-000000000101",
      },
    });

    expect(sentHeaders().get("x-asym-tenant")).toBe(SCOPE.tenantId);
    expect(sentHeaders().get("x-asym-assignment")).toBe(SCOPE.assignmentId);
    const firstCall1 = fetchMock.mock.calls[0];
    assert.isDefined(firstCall1);
    expect(firstCall1[1]?.method).toBe("POST");
  });

  it("sends neither header from a document with no scope, and drops a caller's copy", async () => {
    const { ownApiFetch } = await load();

    await ownApiFetch("/api/auth/demo-account", {
      headers: { "x-asym-tenant": "00000000-0000-0000-0000-000000000001" },
    });

    expect(sentHeaders().has("x-asym-tenant")).toBe(false);
    expect(sentHeaders().has("x-asym-assignment")).toBe(false);
  });

  it("never takes a response from the HTTP cache, which keys by address alone", async () => {
    const { ownApiFetch } = await load();
    await renderDocumentScope(SCOPE);

    await ownApiFetch("/api/admin/crm/records", { cache: "force-cache" });

    const firstCall2 = fetchMock.mock.calls[0];
    assert.isDefined(firstCall2);
    expect(firstCall2[1]?.cache).toBe("no-store");
  });

  it.each([
    "https://example.org/api/admin/funds",
    "//example.org/api/admin/funds",
    "/web-studio/api/pages",
    "/apiary",
    "api/admin/funds",
  ])(
    "refuses %s before any request, so the headers never leave the app",
    async (path) => {
      const { ownApiFetch, OwnApiPathError } = await load();
      await renderDocumentScope(SCOPE);

      expect(() => ownApiFetch(path)).toThrow(OwnApiPathError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("ownApiDownload", () => {
  it("fetches the file with the document's scope and hands it to the browser", async () => {
    const { ownApiDownload } = await load();
    await renderDocumentScope(SCOPE);
    fetchMock.mockResolvedValue(
      new Response("a,b\n", {
        status: 200,
        headers: {
          "content-disposition": 'attachment; filename="donors.csv"',
        },
      }),
    );
    const createObjectURL = vi.fn(() => "blob:own-api");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL, revokeObjectURL }),
    );
    const clicks: { href: string; download: string }[] = [];

    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function recordClick(this: HTMLAnchorElement) {
        clicks.push({ href: this.href, download: this.download });
      });

    await ownApiDownload("/api/admin/crm/reports/export?slice=donors");

    expect(sentHeaders().get("x-asym-tenant")).toBe(SCOPE.tenantId);
    expect(sentHeaders().get("x-asym-assignment")).toBe(SCOPE.assignmentId);
    expect(clicks).toEqual([{ href: "blob:own-api", download: "donors.csv" }]);
    click.mockRestore();
  });

  it("hands over nothing when the page's own check refuses the file", async () => {
    const { ownApiDownload } = await load();
    fetchMock.mockResolvedValue(
      new Response("half a file", { headers: { "x-asym-sha256": "whole" } }),
    );
    const createObjectURL = vi.fn(() => "blob:own-api");
    vi.stubGlobal(
      "URL",
      Object.assign(class extends URL {}, {
        createObjectURL,
        revokeObjectURL: vi.fn(),
      }),
    );

    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockReturnValue();

    const seen: (string | null)[] = [];

    await expect(
      ownApiDownload("/api/admin/accounting/auditor-export", {
        check: async (file, headers) => {
          seen.push(await file.text(), headers.get("x-asym-sha256"));
          throw new Error("Not the whole file");
        },
      }),
    ).rejects.toThrow("Not the whole file");

    expect(seen).toStrictEqual(["half a file", "whole"]);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it("rejects with the route's message when the route refuses", async () => {
    const { ownApiDownload } = await load();
    fetchMock.mockResolvedValue(
      Response.json({ error: "Forbidden" }, { status: 403 }),
    );

    await expect(ownApiDownload("/api/donor/statements/2026")).rejects.toThrow(
      "Forbidden",
    );
  });

  it("rejects with the status, so the page can say in plain words what went wrong", async () => {
    const { ownApiDownload, OwnApiDownloadError } = await load();
    fetchMock.mockResolvedValue(new Response("", { status: 401 }));

    const failure = await ownApiDownload("/api/donor/statements/2026").catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(OwnApiDownloadError);
    assert.instanceOf(failure, OwnApiDownloadError);
    expect(failure.status).toBe(401);
  });

  describe("a route that asks the person to confirm their identity", () => {
    const identityRequest = () =>
      Response.json(
        {
          code: "FRESH_PROOF_REQUIRED",
          error: "Confirm your identity to continue.",
        },
        { status: 403, headers: { "x-asym-fresh-proof": "required" } },
      );

    it("is asked for the same file again once the open identity dialog reports a confirmation", async () => {
      const { ownApiDownload, waitForStaffProofWith } = await load();
      await renderDocumentScope(SCOPE);
      fetchMock.mockResolvedValueOnce(identityRequest()).mockResolvedValueOnce(
        new Response("a,b\n", {
          headers: {
            "content-disposition": 'attachment; filename="donors.csv"',
          },
        }),
      );
      vi.stubGlobal(
        "URL",
        Object.assign(URL, {
          createObjectURL: vi.fn(() => "blob:own-api"),
          revokeObjectURL: vi.fn(),
        }),
      );
      const handedOver: string[] = [];

      const click = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(function recordClick(this: HTMLAnchorElement) {
          handedOver.push(this.download);
        });

      let confirm!: (confirmed: boolean) => void;

      const dialog = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            confirm = resolve;
          }),
      );

      waitForStaffProofWith(dialog);

      const check = vi.fn(async (file: Blob) => {
        expect(handedOver).toEqual([]);
        await expect(file.text()).resolves.toBe("a,b\n");
      });

      const download = ownApiDownload(
        "/api/admin/crm/reports/export?slice=donors",
        { check },
      );

      await vi.waitFor(() => expect(dialog).toHaveBeenCalledOnce());
      expect(check).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(handedOver).toEqual([]);

      confirm(true);
      await download;

      expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
        "/api/admin/crm/reports/export?slice=donors",
        "/api/admin/crm/reports/export?slice=donors",
      ]);
      expect(sentHeaders(1).get("x-asym-tenant")).toBe(SCOPE.tenantId);
      expect(sentHeaders(1).get("x-asym-assignment")).toBe(SCOPE.assignmentId);
      expect(check).toHaveBeenCalledOnce();
      expect(handedOver).toEqual(["donors.csv"]);
      click.mockRestore();
    });

    it.each([
      [
        "the dialog is closed without a confirmation",
        () => Promise.resolve(false),
      ],
      ["no identity dialog is open", () => null],
      ["the page has no identity dialog", null],
    ])(
      "rejects as an identity request, asked once, when %s",
      async (_case, dialog) => {
        const { ownApiDownload, OwnApiDownloadError, waitForStaffProofWith } =
          await load();

        fetchMock.mockResolvedValue(identityRequest());

        if (dialog) {
          waitForStaffProofWith(dialog);
        }

        const failure = await ownApiDownload(
          "/api/admin/crm/reports/export?slice=donors",
        ).catch((error: unknown) => error);

        assert.instanceOf(failure, OwnApiDownloadError);
        expect(failure.status).toBe(403);
        expect(failure.proofRequired).toBe(true);
        expect(failure.message).toBe("Confirm your identity to continue.");
        expect(fetchMock).toHaveBeenCalledOnce();
      },
    );

    it("is the only refusal the identity dialog is waited for", async () => {
      const { ownApiDownload, OwnApiDownloadError, waitForStaffProofWith } =
        await load();

      fetchMock.mockResolvedValue(
        Response.json({ error: "Forbidden" }, { status: 403 }),
      );
      const dialog = vi.fn(() => Promise.resolve(true));
      waitForStaffProofWith(dialog);

      const failure = await ownApiDownload("/api/donor/statements/2026").catch(
        (error: unknown) => error,
      );

      assert.instanceOf(failure, OwnApiDownloadError);
      expect(failure.proofRequired).toBe(false);
      expect(dialog).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("stops waiting for a dialog that has left the page", async () => {
      const { ownApiDownload, OwnApiDownloadError, waitForStaffProofWith } =
        await load();

      fetchMock.mockResolvedValue(identityRequest());
      const dialog = vi.fn(() => Promise.resolve(true));
      const forget = waitForStaffProofWith(dialog);
      forget();

      const failure = await ownApiDownload(
        "/api/admin/crm/reports/export?slice=donors",
      ).catch((error: unknown) => error);

      assert.instanceOf(failure, OwnApiDownloadError);
      expect(dialog).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledOnce();
    });
  });

  describe("the file's address (council round 1 on slice B, SB4)", () => {
    function stubFiles() {
      let next = 0;
      const createObjectURL = vi.fn(() => `blob:own-api-${(next += 1)}`);
      const revokeObjectURL = vi.fn();
      vi.stubGlobal(
        "URL",
        Object.assign(URL, { createObjectURL, revokeObjectURL }),
      );

      const click = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => {});

      fetchMock.mockImplementation(async () => new Response("a,b\n"));

      return { revokeObjectURL, restore: () => click.mockRestore() };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it("stays readable for a minute after the click, as WebKit can still be reading it", async () => {
      vi.useFakeTimers();
      const { ownApiDownload } = await load();
      const files = stubFiles();

      await ownApiDownload("/api/donor/statements/2026");
      await vi.advanceTimersByTimeAsync(59_000);
      expect(files.revokeObjectURL).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      expect(files.revokeObjectURL).toHaveBeenCalledWith("blob:own-api-1");
      files.restore();
    });

    it("is revoked when the next download starts, so files do not pile up", async () => {
      vi.useFakeTimers();
      const { ownApiDownload } = await load();
      const files = stubFiles();

      await ownApiDownload("/api/donor/statements/2026");
      await vi.advanceTimersByTimeAsync(5000);
      expect(files.revokeObjectURL).not.toHaveBeenCalled();

      await ownApiDownload("/api/donor/statements/2025");
      expect(files.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(
        "blob:own-api-1",
      );

      await vi.advanceTimersByTimeAsync(60_000);
      expect(files.revokeObjectURL).toHaveBeenCalledTimes(2);
      expect(files.revokeObjectURL).toHaveBeenLastCalledWith("blob:own-api-2");
      files.restore();
    });
  });
});
