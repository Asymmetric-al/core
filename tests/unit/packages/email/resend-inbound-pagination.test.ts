import { assert, afterEach, describe, expect, it, vi } from "vitest";

import { RESEND_LIMITS } from "../../../../packages/email/constants";
import {
  listReceivedEmailAttachments,
  listReceivedEmails,
} from "../../../../packages/email/resend";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const RECEIVED_SINCE = NOW - 7 * DAY_MS;

function requestUrl(input: RequestInfo | URL | undefined) {
  assert.isDefined(input);

  return new URL(input instanceof Request ? input.url : String(input));
}

function mail(id: string, createdAt: number) {
  return {
    id,
    to: ["team@example.org"],
    from: "sender@example.org",
    created_at: new Date(createdAt).toISOString(),
    subject: `Subject ${id}`,
    bcc: [],
    cc: [],
    reply_to: [],
    received_for: [],
    message_id: `<${id}@example.org>`,
    attachments: [],
  };
}

function attachment(id: string) {
  return {
    id,
    filename: `${id}.txt`,
    content_type: "text/plain",
    download_url: `https://example.invalid/${id}`,
    expires_at: "2026-12-21T00:00:00.000Z",
  };
}

function page(data: unknown[], hasMore: boolean) {
  return Response.json(
    { object: "list", has_more: hasMore, data },
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function serveNewestFirst(rows: { id: string }[]) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = requestUrl(input);
    const limit = Number(url.searchParams.get("limit") ?? "20");
    const after = url.searchParams.get("after");
    const start = after ? rows.findIndex((row) => row.id === after) + 1 : 0;
    const slice = rows.slice(start, start + limit);

    return page(slice, start + limit < rows.length);
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("listReceivedEmails pagination (ISM-26)", () => {
  it("follows the after cursor past the first page until has_more is false", async () => {
    const rows = Array.from({ length: 130 }, (_, index) =>
      mail(`m_${index}`, NOW - index * 60_000),
    );

    const fetchSpy = serveNewestFirst(rows);

    const listing = await listReceivedEmails("re_local_fixture", {
      receivedSince: RECEIVED_SINCE,
    });

    expect(listing.complete).toBe(true);
    expect(listing.messages.map((row) => row.id)).toEqual(
      rows.map((row) => row.id),
    );
    expect(
      fetchSpy.mock.calls.map(([input]) => requestUrl(input).search),
    ).toEqual(["?limit=100", "?limit=100&after=m_99"]);
    expect(requestUrl(fetchSpy.mock.calls[0]?.[0]).pathname).toBe(
      "/emails/receiving",
    );
  });

  it("stops at the first page that reaches mail older than the recovery window", async () => {
    const rows = [
      ...Array.from({ length: 99 }, (_, index) =>
        mail(`m_${index}`, NOW - index * 60_000),
      ),
      mail("m_old", RECEIVED_SINCE - DAY_MS),
      ...Array.from({ length: 150 }, (_, index) =>
        mail(`m_older_${index}`, RECEIVED_SINCE - 2 * DAY_MS - index),
      ),
    ];

    const fetchSpy = serveNewestFirst(rows);

    const listing = await listReceivedEmails("re_local_fixture", {
      receivedSince: RECEIVED_SINCE,
    });

    expect(listing.complete).toBe(true);
    expect(listing.messages).toHaveLength(100);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("reports an incomplete listing when the page budget runs out inside the window", async () => {
    const rows = Array.from(
      { length: (RESEND_LIMITS.maxReceivedEmailListPages + 1) * 100 },
      (_, index) => mail(`m_${index}`, NOW - index),
    );

    const fetchSpy = serveNewestFirst(rows);

    const listing = await listReceivedEmails("re_local_fixture", {
      receivedSince: RECEIVED_SINCE,
    });

    expect(listing.complete).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(
      RESEND_LIMITS.maxReceivedEmailListPages,
    );
  });

  it("reports an incomplete listing when more pages exist but no cursor can be read", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(page([], true));

    const listing = await listReceivedEmails("re_local_fixture", {
      receivedSince: RECEIVED_SINCE,
    });

    expect(listing).toEqual({ messages: [], complete: false });
  });

  it("fails closed on a page longer than the requested limit: keeps only the first 100 rows and reports incomplete, even when has_more is false", async () => {
    const rows = Array.from({ length: 101 }, (_, index) =>
      mail(`m_${index}`, NOW - index),
    );

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(page(rows, false));

    const listing = await listReceivedEmails("re_local_fixture", {
      receivedSince: RECEIVED_SINCE,
    });

    expect(listing.complete).toBe(false);
    expect(listing.messages.map((row) => row.id)).toEqual(
      rows.slice(0, 100).map((row) => row.id),
    );
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("throws when the provider refuses a later page", async () => {
    const rows = Array.from({ length: 101 }, (_, index) =>
      mail(`m_${index}`, NOW - index),
    );

    serveNewestFirst(rows)
      .mockImplementationOnce(async () => page(rows.slice(0, 100), true))
      .mockImplementationOnce(async () =>
        Response.json(
          { name: "rate_limit_exceeded", message: "Too many requests" },
          { status: 429, headers: { "Content-Type": "application/json" } },
        ),
      );

    await expect(
      listReceivedEmails("re_local_fixture", { receivedSince: RECEIVED_SINCE }),
    ).rejects.toThrow("Received mail could not be listed");
  });
});

describe("listReceivedEmailAttachments pagination (ISM-36)", () => {
  const emailId = "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794";

  it("returns every attachment across pages, not the provider's first 20", async () => {
    const rows = Array.from({ length: 105 }, (_, index) =>
      attachment(`att_${index}`),
    );

    const fetchSpy = serveNewestFirst(rows);

    const result = await listReceivedEmailAttachments(
      "re_local_fixture",
      emailId,
    );

    expect(result.success).toBe(true);
    expect(result.data?.map((row) => row.id)).toEqual(
      rows.map((row) => row.id),
    );
    expect(
      fetchSpy.mock.calls.map(([input]) => {
        const url = requestUrl(input);

        return `${url.pathname}${url.search}`;
      }),
    ).toEqual([
      `/emails/receiving/${emailId}/attachments?limit=100`,
      `/emails/receiving/${emailId}/attachments?limit=100&after=att_99`,
    ]);
  });

  it("fails instead of returning a short list when the page budget runs out", async () => {
    const rows = Array.from(
      { length: (RESEND_LIMITS.maxReceivedAttachmentListPages + 1) * 100 },
      (_, index) => attachment(`att_${index}`),
    );

    const fetchSpy = serveNewestFirst(rows);

    const result = await listReceivedEmailAttachments(
      "re_local_fixture",
      emailId,
    );

    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(
      RESEND_LIMITS.maxReceivedAttachmentListPages,
    );
  });

  it("fails on an attachment page longer than the requested limit, even when has_more is false", async () => {
    const rows = Array.from({ length: 101 }, (_, index) =>
      attachment(`att_${index}`),
    );

    vi.spyOn(globalThis, "fetch").mockResolvedValue(page(rows, false));

    const result = await listReceivedEmailAttachments(
      "re_local_fixture",
      emailId,
    );

    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
  });

  it("fails when more attachments exist but no cursor can be read", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(page([], true));

    const result = await listReceivedEmailAttachments(
      "re_local_fixture",
      emailId,
    );

    expect(result.success).toBe(false);
  });

  it.each<[string, unknown]>([
    ["with a blank id", { ...attachment("att_2"), id: "   " }],
    [
      "with a blank download address",
      { ...attachment("att_2"), download_url: " \t" },
    ],
    ["with a repeated id", attachment("att_1")],
    ["without an id", { ...attachment("att_2"), id: "" }],
    [
      "without a download address",
      { ...attachment("att_2"), download_url: null },
    ],
    ["that is no record", null],
  ])("fails instead of leaving out a listed file %s", async (_title, file) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      page([attachment("att_1"), file], false),
    );

    const result = await listReceivedEmailAttachments(
      "re_local_fixture",
      emailId,
    );

    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
  });

  it.each([
    ["no completion flag", { data: [attachment("att_2")] }],
    [
      "an id from the previous page",
      { data: [attachment("att_1")], has_more: false },
    ],
  ])("discards earlier files when a page has %s", async (_title, last) => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(page([attachment("att_1")], true))
      .mockResolvedValueOnce(Response.json(last));

    const result = await listReceivedEmailAttachments(
      "re_local_fixture",
      emailId,
    );

    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
  });

  it("fails when the answer holds no list", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ object: "list", has_more: false }),
    );

    const result = await listReceivedEmailAttachments(
      "re_local_fixture",
      emailId,
    );

    expect(result.success).toBe(false);
  });
});
