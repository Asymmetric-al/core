/** @vitest-environment jsdom */

import { readFileSync } from "node:fs";
import path from "node:path";

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { contributionDetailQueryKey } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";
import {
  LinkedReceiptResendForm,
  ReceiptFileField,
} from "../../../../../apps/admin/app/(app)/contributions/receipt-file-field";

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
  return readFileSync(path.resolve(process.cwd(), relative), "utf-8");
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
    expect(fetchMock).toHaveBeenCalledOnce();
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
      "awaiting_safe_reissue",
      "Waiting for a replacement PDF with the current public names.",
    ],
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

  it("does not poll: its query has no refetch interval and does not refetch on focus", async () => {
    const view = renderField(
      answer(200, {
        state: "pending",
        reason: "awaiting_render",
        receiptNumber: 1042,
        factsVersion: 1,
      }),
    );

    await view.findByText(/In the queue/);

    const [query] = getQueryClient()
      .getQueryCache()
      .getAll()
      .filter((entry) => entry.queryKey.includes("receipt-file"));

    expect(query).toBeDefined();
    expect(query!.options).toMatchObject({ refetchOnWindowFocus: false });
    expect(
      (query!.options as { refetchInterval?: unknown }).refetchInterval,
    ).toBeUndefined();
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

  it("refreshes gift detail on 409 stale-revision while keeping evidence and idempotencyKey, and renders a scrollable dialog (T2/T3)", async () => {
    const STAGED = "00000000-0000-4000-8000-000000000102";
    const PARENT = "00000000-0000-4000-8000-000000000103";
    const postedBodies: Record<string, unknown>[] = [];

    const replies = [
      new Response(
        JSON.stringify({
          error:
            "This gift changed since you loaded it. Reload the latest detail, review the changes, and submit the action again.",
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      ),
      new Response(
        JSON.stringify({
          requestId: "req-retry",
          result: {
            auditEventId: "audit-1",
            canonicalContribution: {},
            receiptOutcome: {
              status: "emailed",
              reason: "Receipt email accepted for delivery.",
              snapshotId: null,
              affectedFields: [],
              requested: null,
              confirmed: null,
            },
            taskIds: [],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ];

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      postedBodies.push(JSON.parse(String(init?.body ?? "{}")));

      return replies.shift()!;
    });

    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const queryClient = getQueryClient();
    queryClient.clear();
    queryClient.setQueryData(contributionDetailQueryKey(CONTRIBUTION), {
      id: CONTRIBUTION,
      revision: "rev-1",
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const view = render(
      <QueryProvider>
        <LinkedReceiptResendForm
          contributionId={CONTRIBUTION}
          stagedGiftId={STAGED}
          parentId={PARENT}
          sourceSurface="contribution_hub"
          revision="rev-1"
          disabled={false}
        />
      </QueryProvider>,
    );

    fireEvent.click(view.getByRole("button", { name: "Review linked resend" }));

    const dialogContent = document.querySelector(
      "[data-slot='dialog-content']",
    );

    expect(dialogContent).not.toBeNull();
    expect(dialogContent?.className).toContain("overflow-y-auto");

    fireEvent.change(
      view.getByLabelText("Provider message ID or submission key"),
      { target: { value: "msg-409" } },
    );
    fireEvent.change(view.getByLabelText("Evidence reference"), {
      target: { value: "case-409" },
    });
    fireEvent.click(view.getByRole("button", { name: "Authorize one resend" }));

    await view.findByRole("alert");
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: contributionDetailQueryKey(CONTRIBUTION),
    });
    expect(
      (
        view.getByLabelText(
          "Provider message ID or submission key",
        ) as HTMLInputElement
      ).value,
    ).toBe("msg-409");
    expect(
      (view.getByLabelText("Evidence reference") as HTMLInputElement).value,
    ).toBe("case-409");

    view.rerender(
      <QueryProvider>
        <LinkedReceiptResendForm
          contributionId={CONTRIBUTION}
          stagedGiftId={STAGED}
          parentId={PARENT}
          sourceSurface="contribution_hub"
          revision="rev-2"
          disabled={false}
        />
      </QueryProvider>,
    );

    fireEvent.click(view.getByRole("button", { name: "Authorize one resend" }));
    await waitFor(() => expect(postedBodies).toHaveLength(2));
    expect(postedBodies[0]?.expectedRevision).toBe("rev-1");
    expect(postedBodies[1]?.expectedRevision).toBe("rev-2");
    expect(postedBodies[0]?.idempotencyKey).toEqual(
      expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      ),
    );
    expect(postedBodies[1]?.idempotencyKey).toBe(
      postedBodies[0]?.idempotencyKey,
    );
  });

  it("AL-2681 RC1-7: shows Needs review when receipt facts disagree and hides the download button", async () => {
    const view = renderField(
      answer(200, {
        state: "unavailable",
        reason: "inconsistent",
        receiptNumber: 1042,
        factsVersion: 2,
      }),
    );

    await view.findByText("Needs review · receipt facts disagree.");
    expect(view.queryByRole("button", { name: "Download PDF" })).toBeNull();
  });

  it("distinguishes an unavailable stored file from a disagreement in the gift facts", async () => {
    const view = renderField(
      answer(200, {
        state: "unavailable",
        reason: "storage_unavailable",
        receiptNumber: 1042,
        factsVersion: 2,
      }),
    );

    await view.findByText("Needs review · stored receipt file unavailable.");
    expect(view.queryByRole("button", { name: "Download PDF" })).toBeNull();
  });
});
