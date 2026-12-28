// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@asym/ui/components/shadcn/sheet";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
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

import { contributionDetailQueryKey } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";
import {
  LinkedReceiptResendForm,
  ReceiptFileField,
} from "../../../../../apps/admin/app/(app)/contributions/receipt-file-field";

const CONTRIBUTION = "00000000-0000-4000-8000-000000000101";
const STATE_URL = `/api/admin/contributions/${CONTRIBUTION}/receipt-file`;
const PDF_URL = `${STATE_URL}/pdf`;

function answer(status: number, body: unknown) {
  return vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json(body, {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

function openField() {
  return render(
    <QueryProvider>
      <ReceiptFileField contributionId={CONTRIBUTION} />
    </QueryProvider>,
  );
}

function renderField(fetchMock: ReturnType<typeof answer>) {
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: fetchMock,
  });
  getQueryClient().clear();

  return openField();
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
    const [call] = fetchMock.mock.calls;
    assert.isDefined(call);
    const [url] = call;
    expect(url).toBe(STATE_URL);
  });

  it("offers a ready file as an outline Download PDF button that downloads through the own-API wrapper", async () => {
    const fetchMock = answer(200, {
      state: "ready",
      receiptNumber: 1042,
      factsVersion: 1,
      byteSize: 2048,
    });

    const view = renderField(fetchMock);
    const button = await view.findByRole("button", { name: "Download PDF" });

    const pdf = new Response("receipt", {
      headers: { "content-type": "application/pdf" },
    });

    fetchMock.mockResolvedValueOnce(pdf);

    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    const createObjectURL = vi.fn(() => "blob:receipt");
    const revokeObjectURL = vi.fn<(url: string) => void>();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal(
      "URL",
      Object.assign(class extends URL {}, {
        createObjectURL,
        revokeObjectURL,
      }),
    );

    try {
      fireEvent.click(button);
      await vi.waitFor(() => expect(click).toHaveBeenCalledOnce());
      expect(fetchMock).toHaveBeenCalledWith(PDF_URL, {
        signal: undefined,
        credentials: "same-origin",
        cache: "no-store",
        headers: new Headers(),
      });
      expect(createObjectURL).toHaveBeenCalledWith(
        expect.objectContaining({ type: "application/pdf" }),
      );
      expect(click.mock.contexts[0]).toMatchObject({
        download: "download",
        href: "blob:receipt",
      });
      vi.advanceTimersByTime(60_000);
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:receipt");
    } finally {
      vi.useRealTimers();
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.each([
    [
      "awaiting_safe_reissue",
      "Waiting for a replacement PDF with the current public names.",
    ],
    [
      "awaiting_answer",
      "Waiting: say what the donor received, and the receipt is made by itself.",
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

  it("checks again when reopened and withholds the PDF until Retry confirms it is ready", async () => {
    const fetchMock = answer(200, {
      state: "ready",
      receiptNumber: 1042,
      factsVersion: 1,
      byteSize: 2048,
    });

    const first = renderField(fetchMock);
    const download = { name: "Download PDF" };
    await first.findByRole("button", download);
    first.unmount();

    const check = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(check.promise);
    const reopened = openField();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const checkingButton = reopened.getByRole("button", download);
    expect(checkingButton.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(checkingButton);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    check.resolve(new Response(null, { status: 500 }));
    await reopened.findByText(/may be out of date/i);
    expect(reopened.getByText(/PDF was ready at the last check/)).toBeTruthy();
    expect(reopened.queryByRole("button", download)).toBeNull();

    fireEvent.click(reopened.getByRole("button", { name: "Retry" }));
    await reopened.findByRole("button", download);
    expect(reopened.queryByText(/may be out of date/i)).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      STATE_URL,
      STATE_URL,
      STATE_URL,
    ]);
  });

  it("does not restore a ready receipt when closed before the 403 body arrives", async () => {
    const fetchMock = answer(200, {
      state: "ready",
      receiptNumber: 1042,
      factsVersion: 1,
      byteSize: 2048,
    });

    const first = renderField(fetchMock);
    const download = { name: "Download PDF" };
    await first.findByRole("button", download);
    first.unmount();

    const headers = Promise.withResolvers<Response>();
    const body = Promise.withResolvers<string>();
    fetchMock.mockReturnValueOnce(headers.promise);
    const checking = openField();

    const refusal = new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode(await body.promise));
          controller.close();
        },
      }),
      { status: 403 },
    );

    try {
      await act(async () => {
        headers.resolve(refusal);
        await headers.promise;
      });
      checking.unmount();

      const recheck = Promise.withResolvers<Response>();
      fetchMock.mockReturnValueOnce(recheck.promise);
      const reopened = openField();
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(reopened.queryByText(/PDF was ready/)).toBeNull();
      expect(reopened.queryByRole("button", download)).toBeNull();

      recheck.resolve(new Response(null, { status: 500 }));
      await reopened.findByText("Couldn't check the receipt file.");
      expect(
        reopened.queryByText(/PDF was ready|may be out of date/),
      ).toBeNull();
      expect(reopened.queryByRole("button", download)).toBeNull();
    } finally {
      body.resolve('{"error":"Forbidden"}');
    }
  });

  it.each([
    [403, "You can't download receipt files.", 500],
    [404, "No receipt for this gift.", 200],
  ] as const)(
    "keeps a pending status on refresh failure, then withdraws it on %i",
    async (status, message, refreshStatus) => {
      const fetchMock = answer(200, {
        state: "pending",
        reason: "awaiting_safe_reissue",
        receiptNumber: 1042,
        factsVersion: 1,
      });

      const view = renderField(fetchMock);
      const gift = { queryKey: contributionDetailQueryKey(CONTRIBUTION) };
      await view.findByText("Being reissued");
      fetchMock.mockResolvedValueOnce(
        new Response("not JSON", { status: refreshStatus }),
      );
      await act(() => getQueryClient().invalidateQueries(gift));
      await view.findByText(/may be out of date/i);
      expect(view.getByText("Being reissued")).toBeTruthy();
      expect(view.getByText(/Waiting for a replacement PDF/)).toBeTruthy();

      fetchMock.mockResolvedValueOnce(new Response(null, { status }));
      fireEvent.click(view.getByRole("button", { name: "Retry" }));
      await view.findByText(message);
      expect(view.queryByText("Being reissued")).toBeNull();
      expect(view.queryByText(/may be out of date/i)).toBeNull();
      expect(view.queryByRole("button")).toBeNull();

      fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
      await act(() => getQueryClient().invalidateQueries(gift));
      await view.findByText("Couldn't check the receipt file.");
      expect(view.queryByText("Being reissued")).toBeNull();
      expect(view.queryByText(message)).toBeNull();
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
    await expect(
      view.findByText("Couldn't check the receipt file."),
    ).resolves.toBeTruthy();
  });

  it("(bot 6) after a failed read it offers Retry, which asks again", async () => {
    const replies = [
      Response.json(
        { error: "Internal error" },
        {
          status: 500,
          headers: { "content-type": "application/json" },
        },
      ),
      Response.json(
        {
          state: "ready",
          receiptNumber: 1042,
          factsVersion: 1,
          byteSize: 2048,
        },
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ];

    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      const reply = replies.shift();
      assert.isDefined(reply);

      return reply;
    });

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

    const query = getQueryClient()
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey.includes("receipt-file"));

    assert.isDefined(query);
    expect(query.options).toMatchObject({ refetchOnWindowFocus: false });
    expect(
      "refetchInterval" in query.options
        ? query.options.refetchInterval
        : undefined,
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

  it("distinguishes the receipt email identifier from the selected provider evidence", () => {
    const view = render(
      <QueryProvider>
        <LinkedReceiptResendForm
          contributionId={CONTRIBUTION}
          stagedGiftId="00000000-0000-4000-8000-000000000102"
          parentId="00000000-0000-4000-8000-000000000103"
          sourceSurface="contribution_hub"
          disabled={false}
        />
      </QueryProvider>,
    );

    fireEvent.click(view.getByRole("button", { name: "Review linked resend" }));

    const identifier = view.getByRole("textbox", {
      name: "Provider message ID or submission key",
      description: /email provider.*receipt email.*email administrator/i,
    });

    const reference = view.getByRole("textbox", {
      name: "Evidence reference",
      description: /case number.*confirmed/i,
    });

    fireEvent.change(identifier, { target: { value: "msg-409" } });
    fireEvent.click(view.getByRole("radio", { name: "Provider event" }));
    const submit = view.getByRole("button", { name: "Authorize one resend" });
    fireEvent.change(reference, { target: { value: "event 41" } });
    expect(submit).toHaveProperty("disabled", true);
    expect(
      view.getByRole("textbox", {
        name: "Evidence reference",
        description:
          /event ID.*failure.*bounce.*suppression.*2–160.*letter or digit/i,
      }),
    ).toHaveProperty("value", "event 41");
    fireEvent.change(reference, { target: { value: "event-41" } });
    expect(submit).toHaveProperty("disabled", false);
  });

  it("refreshes gift detail on 409 stale-revision while keeping evidence and idempotencyKey, and renders a scrollable dialog (T2/T3)", async () => {
    const STAGED = "00000000-0000-4000-8000-000000000102";
    const PARENT = "00000000-0000-4000-8000-000000000103";

    const postedBodies: {
      expectedRevision: unknown;
      idempotencyKey: unknown;
    }[] = [];

    const replies = [
      Response.json(
        {
          error:
            "This gift changed since you loaded it. Reload the latest detail, review the changes, and submit the action again.",
        },
        { status: 409, headers: { "content-type": "application/json" } },
      ),
      Response.json(
        {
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
        },
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ];

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const text = init?.body;
      const body: unknown = JSON.parse(z.string().parse(text));
      assert(body instanceof Object && !Array.isArray(body));
      assert("expectedRevision" in body && "idempotencyKey" in body);
      postedBodies.push(body);

      const reply = replies.shift();
      assert.isDefined(reply);

      return reply;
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

    const message = view.getByLabelText(
      "Provider message ID or submission key",
    );

    assert.instanceOf(message, HTMLInputElement);
    expect(message.value).toBe("msg-409");
    const evidence = view.getByLabelText("Evidence reference");
    assert.instanceOf(evidence, HTMLInputElement);
    expect(evidence.value).toBe("case-409");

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

  it("keeps focus on Download PDF while rechecking and on Retry while fetching, then hands focus back on recovery", async () => {
    const ready = () =>
      Response.json(
        {
          state: "ready",
          receiptNumber: 1042,
          factsVersion: 1,
          byteSize: 2048,
        },
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      ready(),
    );

    const view = renderField(fetchMock);
    const gift = { queryKey: contributionDetailQueryKey(CONTRIBUTION) };
    const download = await view.findByRole("button", { name: "Download PDF" });
    download.focus();
    expect(document.activeElement).toBe(download);

    const recheck = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(recheck.promise);
    const invalidation = getQueryClient().invalidateQueries(gift);
    await waitFor(() =>
      expect(
        view
          .getByRole("button", { name: "Download PDF" })
          .getAttribute("aria-disabled"),
      ).toBe("true"),
    );
    expect(document.activeElement).toBe(download);
    fireEvent.click(download);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    recheck.resolve(new Response(null, { status: 500 }));
    await invalidation;
    const retry = await view.findByRole("button", { name: "Retry" });
    await waitFor(() => expect(document.activeElement).toBe(retry));

    const recover = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(recover.promise);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(retry.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(document.activeElement).toBe(retry);

    recover.resolve(ready());

    const recoveredDownload = await view.findByRole("button", {
      name: "Download PDF",
    });

    await waitFor(() => expect(document.activeElement).toBe(recoveredDownload));

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await act(() => getQueryClient().invalidateQueries(gift));
    const missing = await view.findByText("No receipt for this gift.");
    await waitFor(() => expect(document.activeElement).toBe(missing));
  });

  it("keeps focus inside an open Sheet during a no-data Retry and when Retry settles to a pending status", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(null, { status: 500 }),
    );

    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });
    getQueryClient().clear();

    const view = render(
      <QueryProvider>
        <main>
          <h1>Contributions</h1>
          <Sheet open>
            <SheetContent>
              <SheetTitle>Gift detail</SheetTitle>
              <ReceiptFileField contributionId={CONTRIBUTION} />
            </SheetContent>
          </Sheet>
        </main>
      </QueryProvider>,
    );

    const retry = await view.findByRole("button", { name: "Retry" });
    retry.focus();
    expect(document.activeElement).toBe(retry);

    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    fireEvent.click(retry);

    await waitFor(() =>
      expect(retry.getAttribute("aria-disabled")).toBe("true"),
    );

    const pageHeading = view.getByRole("heading", {
      name: "Contributions",
      level: 1,
      hidden: true,
    });

    expect(document.activeElement).toBe(retry);
    expect(document.activeElement).not.toBe(pageHeading);

    pending.resolve(
      Response.json({
        state: "pending",
        reason: "awaiting_render",
        receiptNumber: 1042,
        factsVersion: 1,
      }),
    );

    const status = await view.findByText(/In the queue:/);
    const dialog = view.getByRole("dialog");

    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );
    expect(document.activeElement).toBe(status);
    expect(document.activeElement).not.toBe(pageHeading);
  });
});
