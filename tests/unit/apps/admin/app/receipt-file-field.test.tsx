/** @vitest-environment jsdom */

import { readFileSync } from "node:fs";
import path from "node:path";

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// eslint-disable-next-line no-restricted-imports -- AL-2681: the receipt-file field at its public UI boundary.
import { ReceiptFileField } from "../../../../../apps/admin/app/(app)/contributions/receipt-file-field";

const { ownApiDownloadMock } = vi.hoisted(() => ({
  ownApiDownloadMock: vi.fn(async () => undefined),
}));
vi.mock("@asym/database/own-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/database/own-api")>()),
  ownApiDownload: ownApiDownloadMock,
}));

vi.mock("@asym/database/hooks", () => ({
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY: ["admin", "crm", "records", "detail"],
  ADMIN_CRM_RECORDS_QUERY_KEY: ["admin", "crm", "records"],
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY: [
    "admin",
    "mission-control",
    "needs-attention",
  ],
}));

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

const CONTRIBUTION = "00000000-0000-4000-8000-000000000101";
const STATE_URL = `/api/admin/contributions/${CONTRIBUTION}/receipt-file`;
const PDF_URL = `${STATE_URL}/pdf`;

function answer(status: number, body: unknown) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
}

function renderField(fetchMock: ReturnType<typeof answer>) {
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: fetchMock,
  });
  getQueryClient().clear();
  return render(
    <QueryProvider>
      <ReceiptFileField contributionId={CONTRIBUTION} />
    </QueryProvider>,
  );
}

function readRepoFile(relative: string) {
  return readFileSync(path.resolve(process.cwd(), relative), "utf8");
}

let fetchDescriptor: PropertyDescriptor | undefined;

describe("AL-2681 P4a staff receipt-file field", () => {
  beforeEach(() => {
    fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    if (fetchDescriptor) {
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "fetch");
    }
  });

  it("asks the gift's receipt-file state from the app's own API", async () => {
    const fetchMock = answer(200, {
      state: "pending",
      reason: "awaiting_render",
      receiptNumber: 1042,
      factsVersion: 1,
    });
    const view = renderField(fetchMock);
    await view.findByText(
      "In the queue: files are made every 30 minutes, ten at a time. Reopen the gift to check.",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(STATE_URL);
  });

  it("offers a ready file as an outline Download PDF button that downloads through the own-API wrapper", async () => {
    const view = renderField(
      answer(200, {
        state: "ready",
        receiptNumber: 1042,
        factsVersion: 1,
        byteSize: 2048,
      }),
    );
    const button = await view.findByRole("button", { name: "Download PDF" });
    fireEvent.click(button);
    await waitFor(() =>
      expect(ownApiDownloadMock).toHaveBeenCalledWith(PDF_URL, {}),
    );
  });

  it.each([
    [
      "awaiting_render",
      "In the queue: files are made every 30 minutes, ten at a time. Reopen the gift to check.",
    ],
    [
      "renderer_not_configured",
      "Not made: PDF rendering is not turned on yet.",
    ],
    [
      "render_failed",
      "Not made: rendering failed three times and will not retry on its own.",
    ],
    ["template_unknown", "Not made: its receipt template is not known."],
  ])(
    "shows the line for a file pending for %s, with no button",
    async (reason, line) => {
      const view = renderField(
        answer(200, {
          state: "pending",
          reason,
          receiptNumber: 1042,
          factsVersion: 1,
        }),
      );
      await view.findByText(line);
      expect(view.queryByRole("button", { name: "Download PDF" })).toBeNull();
    },
  );

  it("says a gift with no receipt has none", async () => {
    const view = renderField(answer(404, { error: "Receipt file not found." }));
    await view.findByText("No receipt for this gift.");
    expect(view.queryByRole("button")).toBeNull();
  });

  it("says when the viewer may not download receipt files", async () => {
    const view = renderField(
      answer(403, {
        error: "Forbidden: requires contributions.manage_receipts",
      }),
    );
    await view.findByText("You can't download receipt files.");
    expect(view.queryByRole("button")).toBeNull();
  });

  it("says when the state cannot be read", async () => {
    const view = renderField(answer(500, { error: "Internal error" }));
    await view.findByText("Couldn't check the receipt file.");
  });

  it("(bot 6) after a failed read it offers Retry, which asks again", async () => {
    const replies = [
      new Response(JSON.stringify({ error: "Internal error" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
      new Response(
        JSON.stringify({
          state: "ready",
          receiptNumber: 1042,
          factsVersion: 1,
          byteSize: 2048,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ];
    const fetchMock = vi.fn(async () => replies.shift()!);
    const view = renderField(fetchMock);
    await view.findByText("Couldn't check the receipt file.");

    fireEvent.click(view.getByRole("button", { name: "Retry" }));

    await view.findByRole("button", { name: "Download PDF" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "a ready answer without its size",
      { state: "ready", receiptNumber: 1042, factsVersion: 1 },
    ],
    [
      "a pending answer with a reason the route never gives",
      {
        state: "pending",
        reason: "being_made",
        receiptNumber: 1042,
        factsVersion: 1,
      },
    ],
    ["an answer with no state", { receiptNumber: 1042 }],
  ])(
    "(bot 7) %s is read with the route's schema and shows the error state",
    async (_label, body) => {
      const view = renderField(answer(200, body));
      await view.findByText("Couldn't check the receipt file.");
      expect(view.queryByRole("button", { name: "Download PDF" })).toBeNull();
      expect(view.queryByText(/In the queue/)).toBeNull();
    },
  );

  it("is added to the gift detail sheet after Receipt, moving nothing, only when the server says the viewer may download receipt files, and does not poll", () => {
    const sheet = readRepoFile(
      "apps/admin/app/(app)/contributions/contribution-detail-sheet.tsx",
    );
    const receipt = sheet.indexOf('<DetailField label="Receipt">');
    const file = sheet.indexOf('<DetailField label="Receipt file">');
    const importReview = sheet.indexOf('<DetailField label="Import review">');
    expect(receipt).toBeGreaterThan(-1);
    expect(file).toBeGreaterThan(receipt);
    expect(importReview).toBeGreaterThan(file);
    expect(sheet).toContain(
      "<ReceiptFileField contributionId={contribution.id} />",
    );
    expect(sheet).toMatch(
      /\{receiptFileVisible && \(\s*<DetailField label="Receipt file">\s*<ReceiptFileField contributionId=\{contribution\.id\} \/>/,
    );
    expect(
      readRepoFile(
        "apps/admin/app/(app)/contributions/contribution-detail-overlay.tsx",
      ),
    ).toContain(
      "receiptFileVisible={detailQuery.data?.receiptFileVisible === true}",
    );
    expect(
      readRepoFile("apps/admin/app/(app)/contributions/receipt-file-field.tsx"),
    ).not.toContain("refetchInterval");
  });

  it("uses the shared Button and Skeleton, and no one-off colors", () => {
    const source = readRepoFile(
      "apps/admin/app/(app)/contributions/receipt-file-field.tsx",
    );
    expect(source).toContain('from "@asym/ui/components/shadcn/button"');
    expect(source).toContain('variant="outline"');
    expect(source).toContain('size="sm"');
    expect(source).toContain("useOwnApiDownload");
    expect(source).not.toMatch(/#[0-9a-f]{3,6}\b|bg-(red|green|blue|yellow)-/i);
  });
});
