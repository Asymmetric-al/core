// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";
import { z } from "zod";
import { resolveAssignmentCapabilities } from "../../../../../packages/auth/capabilities/effective-capabilities";
import {
  correctionRequiresApproval,
  resolveCorrectionApprovalPolicy,
} from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { askedEffect, donorEffect } from "./posted-change-effect-fixture";
import { PostedGiftApprovalPanel } from "../../../../../apps/admin/app/(app)/contributions/posted-gift-approval-panel";

const giftId = "10000000-0000-4000-8000-000000000001";
const requestId = "10000000-0000-4000-8000-000000000002";
const nextId = "10000000-0000-4000-8000-000000000003";

const gift = {
  giftId,
  currency: "USD",
  imported: false,
  revision: 0,
  funds: [],
  canRequest: true,
  canRefund: true,
  requests: [
    {
      id: requestId,
      action: "amount_correction",
      proposal: { amountCents: 250 },
      reason: "Check this amount",
      status: "pending",
      decisionReason: null,
      canDecide: true,
    },
  ],
};

function panel(id: string) {
  return (
    <QueryProvider>
      <PostedGiftApprovalPanel donationId={id} />
    </QueryProvider>
  );
}

function stubFetch(
  answer: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    const asked = askedEffect(url, init);

    return asked ? Response.json(donorEffect(asked)) : await answer(url, init);
  });
}

async function tick(name: string) {
  const box = await screen.findByRole("checkbox", { name });

  await waitFor(
    () => expect(box.getAttribute("aria-disabled")).not.toBe("true"),
    { timeout: 5000 },
  );
  fireEvent.click(box);
}

function show(write: () => Promise<Response>, read: unknown = gift) {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST" || init?.method === "PATCH"
      ? await write()
      : Response.json(read),
  );

  stubFetch(fetcher);
  render(panel(giftId));

  return fetcher;
}

function postedGiftBody(init: RequestInit | undefined) {
  const body = init?.body;
  const payload: unknown = JSON.parse(z.string().parse(body));
  assert(payload instanceof Object && !Array.isArray(payload));

  return payload;
}

function delayed() {
  const { promise: response, resolve: finish } =
    Promise.withResolvers<Response>();

  return { write: vi.fn(() => response), finish };
}

async function fillRequest() {
  const amount = await screen.findByLabelText("Amount (USD)");
  fireEvent.change(amount, { target: { value: "2.50" } });
  fireEvent.change(screen.getByLabelText("Request reason"), {
    target: { value: "Check amount" },
  });
  await tick("Confirm this request");

  return screen.getByRole("button", { name: "Submit for approval" });
}

async function fillDecision() {
  fireEvent.change(await screen.findByLabelText("Decision reason"), {
    target: { value: "Checked the amount" },
  });
  await tick("Confirm this decision");
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

test.each([
  {},
  { ...gift, currency: "invalid" },
  { ...gift, giftId: giftId.replaceAll("-", "") },
  {
    ...gift,
    requests: [{ ...gift.requests[0], id: requestId.replaceAll("-", "") }],
  },
  { ...gift, funds: [{ id: nextId.replaceAll("-", ""), name: "Field work" }] },
])("shows the read error for an unexpected successful answer", async (body) => {
  show(vi.fn(), body);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not load gift requests.",
  );
  expect(screen.queryByText("Request recorded.")).toBeNull();
});

test.each([
  [
    "USD",
    20_000,
    0,
    0,
    20_000,
    "200.01",
    "The donor paid $200.00 online.",
    "The donor paid $200.00, so the amount can't be higher than that.",
  ],
  [
    "USD",
    20_000,
    5000,
    0,
    15_000,
    "150.01",
    "The donor paid $200.00 online and got $50.00 back.",
    "The donor paid $200.00 and got $50.00 back, so the amount can't be higher than $150.00.",
  ],
  [
    "USD",
    20_000,
    0,
    5000,
    15_000,
    "150.01",
    "The donor paid $200.00 online and $50.00 was lost in a dispute.",
    "The donor paid $200.00 and $50.00 was lost in a dispute, so the amount can't be higher than $150.00.",
  ],
  [
    "USD",
    10_000,
    null,
    null,
    10_000,
    "100.01",
    "The donor paid $100.00 online.",
    "The donor paid $100.00, so the amount can't be higher than that.",
  ],
  [
    "USD",
    20_000,
    null,
    null,
    15_000,
    "150.01",
    "The donor paid $200.00 online. The amount can be corrected up to $150.00.",
    "The amount can't be higher than $150.00.",
  ],
  [
    "JPY",
    2000,
    500,
    250,
    1250,
    "1251",
    "The donor paid ¥2,000 online and got ¥500 back, and ¥250 was lost in a dispute.",
    "The donor paid ¥2,000 and got ¥500 back, and ¥250 was lost in a dispute, so the amount can't be higher than ¥1,250.",
  ],
] as const)(
  "describes a %s online payment of %i after %s back and %s lost",
  async (
    currency,
    paidCents,
    refundedCents,
    lostCents,
    maximumCents,
    tooMuch,
    info,
    problem,
  ) => {
    const write = vi.fn(async () => Response.json({}));
    show(write, {
      ...gift,
      currency,
      requests: [],
      onlinePayment: {
        currency,
        paidCents,
        refundedCents,
        lostCents,
        maximumCents,
      },
    });
    const amount = await screen.findByLabelText(`Amount (${currency})`);
    const description = screen.getByText(info);
    expect(amount.getAttribute("aria-describedby")?.split(" ")).toContain(
      description.id,
    );
    fireEvent.change(amount, { target: { value: tooMuch } });
    const error = screen.getByText(`This gift was paid online. ${problem}`);
    expect(amount.getAttribute("aria-invalid")).toBe("true");
    expect(amount.getAttribute("aria-describedby")?.split(" ")).toContain(
      error.id,
    );
    expect(write).not.toHaveBeenCalled();
    fireEvent.change(amount, {
      target: {
        value: currency === "JPY" ? "1250" : String(maximumCents / 100),
      },
    });
    expect(amount.getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByText(/This gift was paid online/)).toBeNull();
  },
);

test("explains why a fully returned online payment cannot be corrected", async () => {
  show(vi.fn(), {
    ...gift,
    requests: [],
    onlinePayment: {
      currency: "USD",
      paidCents: 10_000,
      refundedCents: 10_000,
      lostCents: 0,
      maximumCents: 0,
    },
  });
  const amount = await screen.findByLabelText("Amount (USD)");
  fireEvent.change(amount, { target: { value: "0.01" } });
  expect(
    screen.getByText(
      "This gift was paid online. The donor paid $100.00 and got $100.00 back, so its amount can't be corrected any more.",
    ),
  ).toBeTruthy();
});

test("renders a hyphenless proposal fund ID as Selected fund alongside the other requests", async () => {
  const fundId = "10000000-0000-4000-8000-000000000004";
  show(vi.fn(), {
    ...gift,
    funds: [{ id: fundId, name: "Field work" }],
    requests: [
      ...gift.requests,
      {
        ...gift.requests[0],
        id: nextId,
        action: "fund_correction",
        proposal: { fundId: fundId.replaceAll("-", "") },
        reason: "Correct the fund",
      },
    ],
  });
  await expect(
    screen.findByText("Change fund · Selected fund"),
  ).resolves.toBeTruthy();
  expect(screen.getByText("Check this amount")).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

test.each(["request", "decision"])(
  "shows an error for a malformed successful %s answer",
  async (kind) => {
    show(async () => Response.json({}));

    if (kind === "request") {
      fireEvent.click(await fillRequest());
    } else {
      await fillDecision();
      fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    }

    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
    expect(screen.queryByText("Request recorded.")).toBeNull();

    expect(
      screen.getByLabelText(
        kind === "request" ? "Request reason" : "Decision reason",
      ),
    ).toHaveProperty(
      "value",
      kind === "request" ? "Check amount" : "Checked the amount",
    );
  },
);

test("keeps typed request text and the saved list on a transient reread failure (ISM-04)", async () => {
  let reads = 0;

  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST" || init?.method === "PATCH") {
      return Response.json({});
    }

    reads++;

    if (reads === 1) {
      return Response.json({ ...gift, requests: [] });
    }

    return Response.json({ error: "Transient" }, { status: 503 });
  });

  stubFetch(fetcher);
  render(panel(giftId));

  const amount = await screen.findByLabelText("Amount (USD)");
  fireEvent.change(amount, { target: { value: "2.50" } });
  fireEvent.change(screen.getByLabelText("Request reason"), {
    target: { value: "Save me through 503" },
  });

  await act(async () => {
    await getQueryClient().refetchQueries();
  });

  await screen.findByText(/may be out of date/i);
  expect(screen.getByLabelText("Request reason")).toHaveProperty(
    "value",
    "Save me through 503",
  );
  expect(screen.getByLabelText("Amount (USD)")).toHaveProperty("value", "2.50");
});

test("withdraws the panel on a 403 reread (ISM-04)", async () => {
  let reads = 0;

  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST" || init?.method === "PATCH") {
      return Response.json({});
    }

    reads++;

    if (reads === 1) {
      return Response.json({ ...gift, requests: [] });
    }

    return Response.json({ error: "Denied" }, { status: 403 });
  });

  stubFetch(fetcher);
  render(panel(giftId));

  await screen.findByLabelText("Request reason");
  await act(async () => {
    await getQueryClient().refetchQueries();
  });

  await waitFor(() => {
    expect(screen.queryByLabelText("Request reason")).toBeNull();
  });
});

test.each([
  [200, "Could not confirm whether the request was saved."],
  [502, "Could not save the request."],
] as const)(
  "refreshes the saved request and keeps the draft after a %i unconfirmed POST",
  async (status, message) => {
    const refresh = delayed();

    const read = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ ...gift, requests: [] }))
      .mockImplementation(refresh.write);

    stubFetch((_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST"
        ? Promise.resolve(Response.json({}, { status }))
        : read(),
    );
    render(panel(giftId));
    const submit = await fillRequest();
    fireEvent.click(submit);
    await waitFor(() => expect(refresh.write).toHaveBeenCalledOnce());
    expect(submit).toHaveProperty("disabled", true);
    await act(async () =>
      refresh.finish(
        Response.json({
          ...gift,
          requests: [{ ...gift.requests[0], reason: "Check amount" }],
        }),
      ),
    );
    expect((await screen.findByRole("listitem")).textContent).toContain(
      "Check amount",
    );
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(screen.getByLabelText("Request reason")).toHaveProperty(
      "value",
      "Check amount",
    );
    expect(screen.getByLabelText("Amount (USD)")).toHaveProperty(
      "value",
      "2.50",
    );
  },
);

test("locks the draft and sends only once until the request settles", async () => {
  const gate = delayed();
  show(gate.write);
  const submit = await fillRequest();
  const form = submit.closest("form");
  assert.isNotNull(form);
  fireEvent.submit(form);
  await waitFor(() => expect(gate.write).toHaveBeenCalledOnce());
  const reason = screen.getByLabelText("Request reason");

  for (const field of [
    reason,
    screen.getByLabelText("Amount (USD)"),
    screen.getByRole("checkbox", { name: "Confirm this request" }),
    screen.getByRole("combobox", { name: "Proposed change" }),
  ]) {
    expect(
      field.matches(":disabled") ||
        field.getAttribute("aria-disabled") === "true",
    ).toBe(true);
  }

  fireEvent.change(reason, { target: { value: "Different draft" } });
  expect(reason).toHaveProperty("value", "Check amount");
  fireEvent.submit(form);
  expect(gate.write).toHaveBeenCalledOnce();
  await act(async () =>
    gate.finish(Response.json({ id: requestId, status: "pending" })),
  );
  await expect(screen.findByText("Request recorded.")).resolves.toBeTruthy();
});

test.each(["Approve request", "Refuse request"])(
  "sends only the first synchronous press on %s and unlocks after refusal",
  async (label) => {
    const gate = delayed();

    const write = vi
      .fn()
      .mockImplementationOnce(gate.write)
      .mockResolvedValueOnce(
        Response.json({ id: requestId, status: "approved" }),
      );

    show(write);
    await fillDecision();
    const first = screen.getByRole("button", { name: label });

    const other = screen.getByRole("button", {
      name: label === "Approve request" ? "Refuse request" : "Approve request",
    });

    await act(async () => {
      first.click();
      other.click();
    });
    expect(write).toHaveBeenCalledOnce();
    await act(async () =>
      gate.finish(
        Response.json({ error: "Decision refused." }, { status: 403 }),
      ),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Decision refused.",
    );
    expect(
      screen
        .getByRole("button", { name: "Approve request" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await tick("Confirm this decision");
    fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    await expect(screen.findByText("Request approved.")).resolves.toBeTruthy();
    expect(write).toHaveBeenCalledTimes(2);
  },
);

test.each(["submit", "approve", "refuse"])(
  "announces a pending %s and labels the pressed button",
  async (kind) => {
    const gate = delayed();
    show(gate.write);
    let button;
    let pending: RegExp;

    if (kind === "submit") {
      button = await fillRequest();
      pending = /submitting/i;
    } else {
      await fillDecision();
      pending = kind === "approve" ? /approving/i : /refusing/i;
      button = screen.getByRole("button", {
        name: kind === "approve" ? "Approve request" : "Refuse request",
      });
    }

    fireEvent.click(button);

    await waitFor(() => expect(button.textContent).toMatch(pending));
    expect(
      screen
        .getAllByRole("status")
        .some((line) => pending.test(line.textContent ?? "")),
    ).toBe(true);
    await act(async () =>
      gate.finish(
        Response.json({
          id: requestId,
          status: kind === "submit" ? "pending" : "refused",
        }),
      ),
    );
  },
);

test.each(["request", "decision"])(
  "refetches the original gift's requests when a %s succeeds after switching gifts",
  async (kind) => {
    const gate = delayed();
    const readOriginal = vi.fn(() => Response.json(gift));

    const readNext = vi.fn(() =>
      Response.json({ ...gift, giftId: nextId, requests: [] }),
    );

    stubFetch((url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST" || init?.method === "PATCH") {
        return gate.write();
      }

      return Promise.resolve(
        (url instanceof Request ? url.url : String(url)).includes(nextId)
          ? readNext()
          : readOriginal(),
      );
    });

    const view = render(panel(giftId));

    if (kind === "request") {
      fireEvent.click(await fillRequest());
    } else {
      await fillDecision();
      fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    }

    await waitFor(() => expect(gate.write).toHaveBeenCalledOnce());
    view.rerender(panel(nextId));
    await screen.findByText("No change requests.");
    await act(async () =>
      gate.finish(
        Response.json({
          id: requestId,
          status: kind === "request" ? "pending" : "approved",
        }),
      ),
    );
    await waitFor(() => expect(getQueryClient().isMutating()).toBe(0));
    view.rerender(panel(giftId));
    await waitFor(() => expect(readOriginal).toHaveBeenCalledTimes(2));
    expect(readNext).toHaveBeenCalledOnce();
  },
);

test("preserves the newly opened gift's draft when a previous gift's send finishes", async () => {
  const gate = delayed();
  stubFetch(
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST"
        ? await gate.write()
        : Response.json({
            ...gift,
            giftId: (url instanceof Request ? url.url : String(url)).includes(
              nextId,
            )
              ? nextId
              : giftId,
          }),
    ),
  );
  const view = render(panel(nextId));
  await screen.findByLabelText("Amount (USD)");
  view.rerender(panel(giftId));
  fireEvent.click(await fillRequest());
  await waitFor(() => expect(gate.write).toHaveBeenCalledOnce());
  view.rerender(panel(nextId));
  const reason = await screen.findByLabelText("Request reason");
  fireEvent.change(reason, { target: { value: "Review the second gift" } });
  await act(async () =>
    gate.finish(Response.json({ id: requestId, status: "pending" })),
  );
  expect(reason).toHaveProperty("value", "Review the second gift");
  expect(screen.queryByText("Request recorded.")).toBeNull();
});

test("shows an actionable error when an upstream approval failure returns HTML", async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        giftId,
        currency: "usd",
        imported: false,
        revision: 0,
        funds: [],
        canRequest: false,
        canRefund: false,
        requests: [
          {
            id: requestId,
            action: "amount_correction",
            proposal: { amountCents: 150 },
            reason: "Check donation",
            status: "pending",
            decisionReason: null,
            canDecide: true,
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      new Response("<html>Unavailable</html>", { status: 502 }),
    );

  stubFetch(fetchMock);
  const view = render(panel(nextId));

  fireEvent.change(await view.findByLabelText("Decision reason"), {
    target: { value: "Checked request" },
  });
  await tick("Confirm this decision");
  fireEvent.click(view.getByRole("button", { name: "Approve request" }));
  expect((await view.findByRole("alert")).textContent).toContain(
    "Could not save the request.",
  );
  expect(
    within(view.getByRole("listitem")).getByText("Check donation"),
  ).toBeTruthy();
  expect(fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual(
    ["GET", "PATCH"],
  );
});

test("keeps the submitted draft and server 503 error while the request is in flight", async () => {
  const response = delayed();

  const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST"
      ? await response.write()
      : Response.json({
          giftId: "10000000-0000-4000-8000-000000000021",
          currency: "usd",
          imported: false,
          revision: 0,
          funds: [],
          canRequest: true,
          canRefund: false,
          requests: [],
        }),
  );

  stubFetch(fetchMock);
  const view = render(panel("10000000-0000-4000-8000-000000000022"));

  const amount = await view.findByLabelText("Amount (USD)");
  fireEvent.change(amount, { target: { value: "1.50" } });
  fireEvent.change(view.getByLabelText("Request reason"), {
    target: { value: "Check amount" },
  });
  await tick("Confirm this request");
  fireEvent.click(view.getByRole("button", { name: "Submit for approval" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect.soft(amount.matches(":disabled")).toBe(true);
  response.finish(
    Response.json({ error: "Please try again" }, { status: 503 }),
  );
  expect((await view.findByRole("alert")).textContent).toContain(
    "Please try again",
  );
  assert.instanceOf(amount, HTMLInputElement);
  expect(amount.value).toBe("1.50");
  expect(fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual(
    ["GET", "POST", "GET"],
  );
});

test("retains the draft and key when a successful execution response is indeterminate", async () => {
  const postReplies = [
    () => Response.json({ accepted: true }),
    () => Response.json({ id: giftId, status: "applied" }),
  ];

  function nextReply() {
    const reply = postReplies.shift();
    assert.isDefined(reply);

    return reply();
  }

  const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST"
      ? nextReply()
      : Response.json({
          giftId,
          currency: "usd",
          imported: false,
          funds: [],
          lines: [],
          revision: 0,
          directActions: ["amount_correction"],
          canRequest: true,
          canRefund: false,
          requests: [],
        }),
  );

  stubFetch(fetchMock);
  const view = render(panel(giftId));

  const input = await view.findByLabelText("Amount (USD)");
  fireEvent.change(input, { target: { value: "8.00" } });
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Reviewed amount" },
  });
  await tick("Confirm this correction");
  fireEvent.click(view.getByRole("button", { name: "Apply correction" }));
  expect((await view.findByRole("alert")).textContent).toMatch(
    /could not confirm/i,
  );
  assert.instanceOf(input, HTMLInputElement);
  expect(input.value).toBe("8.00");
  fireEvent.click(view.getByRole("button", { name: "Apply correction" }));
  await waitFor(() =>
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3),
  );

  const posted = fetchMock.mock.calls
    .filter((call) => call[1]?.method === "POST")
    .map(([, init]) => postedGiftBody(init));

  expect(posted).toHaveLength(2);
  expect(posted[1]).toEqual(posted[0]);
  expect(posted[0]).toMatchObject({
    execute: true,
    revision: 0,
    proposal: { amountCents: 800 },
  });
});

const directGiftId = "10000000-0000-4000-8000-000000000021";

const directView = {
  giftId: directGiftId,
  currency: "usd",
  imported: false,
  funds: [],
  lines: [],
  revision: 1,
  canRequest: false,
  canRefund: true,
  requests: [],
};

test.each([
  { retry: false, canApply: true },
  { retry: false, canApply: false },
  { retry: true, canApply: true },
  { retry: true, canApply: false },
])(
  "binds a Named confirmation to the reviewed revision (retry=$retry, canApply=$canApply)",
  async ({ retry, canApply }) => {
    const viewData = { ...directView, directActions: ["anonymity_correction"] };
    const client = getQueryClient();
    client.removeQueries({ queryKey: ["posted-gift-requests"] });

    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ accepted: true })
        : Response.json(viewData),
    );

    stubFetch(fetchMock);
    const view = render(panel(`visibility-review-${String(retry)}`));

    fireEvent.mouseDown(await view.findByLabelText("Donor visibility"));
    const named = await view.findByRole("option", { name: "Named" });
    fireEvent.pointerDown(named, { pointerType: "mouse", buttons: 1 });
    fireEvent.click(named);
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Reviewed donor visibility" },
    });

    const checkbox = view.getByRole("checkbox", {
      name: "Confirm this correction",
    });

    const submit = view.getByRole("button", { name: "Apply correction" });
    await tick("Confirm this correction");
    expect(submit).toHaveProperty("disabled", false);

    if (retry) {
      fireEvent.click(submit);
    }

    const alert = retry
      ? await view.findByRole("alert")
      : view.queryByRole("alert");

    expect(alert?.textContent).toBe(
      retry
        ? "Could not confirm whether the request was saved. Retry this same decision."
        : undefined,
    );
    expect(view.queryAllByRole("alert")).toHaveLength(retry ? 1 : 0);

    const submissions = () =>
      fetchMock.mock.calls
        .filter(([, init]) => init?.method === "POST")
        .map(([, init]) => postedGiftBody(init));

    const first = submissions();
    expect(first).toMatchObject(
      retry ? [{ revision: 1, proposal: { anonymous: false } }] : [],
    );

    await act(async () => {
      client.setQueriesData(
        { queryKey: ["posted-gift-requests"] },
        {
          ...viewData,
          revision: 2,
          canRequest: !canApply,
          directActions: canApply ? viewData.directActions : [],
          requests: [
            {
              id: directGiftId,
              action: "anonymity_correction",
              proposal: { anonymous: true },
              reason: "Intervening anonymity decision",
              status: "approved",
              canDecide: false,
            },
          ],
        },
      );
    });
    await view.findByText("Intervening anonymity decision");
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    expect
      .soft(submit.textContent)
      .toBe(retry || canApply ? "Apply correction" : "Submit for approval");
    expect(submit).toHaveProperty("disabled", !retry);
    const form = submit.closest("form");
    assert.isNotNull(form);

    if (retry) {
      fireEvent.click(submit);
    } else {
      fireEvent.submit(form);
    }

    await waitFor(() => expect(submissions()).toHaveLength(retry ? 2 : 0));
    expect(submissions()).toEqual([...first, ...first]);
  },
);

test("refreshes the CRM contribution list after applying a posted correction", async () => {
  const client = getQueryClient();
  const list = ["admin", "crm", "records", "donations"];
  client.setQueryData(list, []);
  stubFetch(
    vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ id: directGiftId, status: "applied" })
        : Response.json({
            ...directView,
            directActions: ["amount_correction"],
          }),
    ),
  );
  const view = render(panel("shared-consumers"));
  fireEvent.change(await view.findByLabelText("Amount (USD)"), {
    target: { value: "10.00" },
  });
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Reviewed amount" },
  });
  await tick("Confirm this correction");
  fireEvent.click(view.getByRole("button", { name: "Apply correction" }));
  await view.findByText("Correction applied.");
  expect(client.getQueryState(list)?.isInvalidated).toBe(true);
});

test("starts on the permitted refund and switches away when the refreshed choices remove it", async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ...directView, directActions: ["refund"] }),
    )
    .mockResolvedValueOnce(
      Response.json({ id: directGiftId, status: "queued" }),
    )
    .mockResolvedValueOnce(
      Response.json({
        ...directView,
        canRefund: false,
        directActions: ["amount_correction"],
        revision: 2,
      }),
    );

  stubFetch(fetchMock);
  const view = render(panel(directGiftId));
  fireEvent.change(await view.findByLabelText("Amount (USD)"), {
    target: { value: "2.50" },
  });
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Reviewed refund" },
  });
  await tick("Confirm this refund");
  fireEvent.click(await view.findByRole("button", { name: "Queue refund" }));
  await expect(
    view.findByRole("button", { name: "Apply correction" }),
  ).resolves.toBeTruthy();
  const secondCall = fetchMock.mock.calls[1];
  assert.isDefined(secondCall);
  expect(postedGiftBody(secondCall[1])).toMatchObject({
    action: "refund",
    execute: true,
  });
});

test("keeps a posted conflict message, reloads the gift revision and requires a new confirmation", async () => {
  const viewData = { ...directView, directActions: ["amount_correction"] };

  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(viewData))
    .mockResolvedValueOnce(
      Response.json(
        { error: "The reviewed gift revision changed." },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ ...viewData, revision: 2 }))
    .mockResolvedValueOnce(
      Response.json({ id: directGiftId, status: "applied" }),
    )
    .mockResolvedValueOnce(Response.json({ ...viewData, revision: 3 }));

  stubFetch(fetchMock);
  const view = render(panel("10000000-0000-4000-8000-000000000023"));
  fireEvent.change(await view.findByLabelText("Amount (USD)"), {
    target: { value: "12.50" },
  });
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Reviewed amount" },
  });

  await tick("Confirm this correction");
  const submit = view.getByRole("button", { name: "Apply correction" });
  fireEvent.click(submit);
  expect((await view.findByRole("alert")).textContent).toContain(
    "The reviewed gift revision changed.",
  );
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(submit).toHaveProperty("disabled", true);
  await tick("Confirm this correction");
  fireEvent.click(submit);
  await view.findByText("Correction applied.");
  expect(
    fetchMock.mock.calls
      .filter((call) => call[1]?.method === "POST")
      .map(([, init]) => {
        const body = postedGiftBody(init);
        assert("revision" in body);

        return body.revision;
      }),
  ).toEqual([1, 2]);
});

function postedBodies(fetchMock: ReturnType<typeof show>) {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([, init]) => postedGiftBody(init));
}

test.each([
  {
    name: "requested amount change",
    view: { ...gift, revision: 0, requests: [] },
    action: "amount_correction" as const,
    button: "Submit for approval",
    pending: "Submitting request…",
    typed: "125",
    cents: 12_500,
    preview: "Change amount: $125.00",
    reason: "Request reason",
    confirm: "Confirm this request",
    execute: undefined,
  },
  {
    name: "direct amount change",
    view: { ...directView, directActions: ["amount_correction"] },
    action: "amount_correction" as const,
    button: "Apply correction",
    pending: "Applying correction…",
    typed: "1250.5",
    cents: 125_050,
    preview: "Change amount: $1,250.50",
    reason: "Reason",
    confirm: "Confirm this correction",
    execute: true,
  },
  {
    name: "direct refund",
    view: { ...directView, directActions: ["refund"] },
    action: "refund" as const,
    button: "Queue refund",
    pending: "Queueing refund…",
    typed: "2.50",
    cents: 250,
    preview: "Refund gift: $2.50",
    reason: "Reason",
    confirm: "Confirm this refund",
    execute: true,
  },
])(
  "takes the $name in dollars and sends minor units",
  async ({
    view,
    action,
    button,
    pending,
    typed,
    cents,
    preview,
    reason,
    confirm,
    execute,
  }) => {
    const gate = delayed();
    const fetchMock = show(gate.write, view);
    const amount = await screen.findByLabelText("Amount (USD)");
    expect(screen.queryByLabelText("Amount in cents")).toBeNull();
    expect(amount.getAttribute("inputmode")).toBe("decimal");
    fireEvent.change(amount, { target: { value: typed } });
    expect(screen.getByText(preview)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(reason), {
      target: { value: "Reviewed amount" },
    });
    await tick(confirm);
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(gate.write).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: pending })).toBeTruthy();
    const [body] = postedBodies(fetchMock);
    assert.isDefined(body);
    expect(body).toMatchObject({ action, proposal: { amountCents: cents } });
    expect("execute" in body ? body.execute : undefined).toBe(execute);
    await act(async () =>
      gate.finish(
        Response.json({
          id: requestId,
          status: execute
            ? { amount_correction: "applied", refund: "queued" }[action]
            : "pending",
        }),
      ),
    );
  },
);

test.each([
  {
    kind: "direct",
    directActions: ["refund"],
    option: "Refund gift",
    reason: "Reason",
    confirm: "Confirm this refund",
    button: "Queue refund",
  },
  {
    kind: "requested",
    directActions: [],
    option: "Request refund",
    reason: "Request reason",
    confirm: "Confirm this request",
    button: "Submit for approval",
  },
])(
  "words a $kind refund as what it does and leaves a recorded request as a request",
  async ({ directActions, option, reason, confirm, button }) => {
    show(vi.fn(), {
      ...directView,
      canRequest: true,
      directActions,
      requests: [
        {
          ...gift.requests[0],
          action: "refund",
          proposal: { amountCents: 400 },
        },
      ],
    });
    expect((await screen.findByRole("listitem")).textContent).toContain(
      "Request refund · $4.00",
    );
    const change = screen.getByLabelText("Proposed change");
    expect(change.textContent).toContain("Change amount");
    fireEvent.mouseDown(change);
    const refund = await screen.findByRole("option", { name: option });
    fireEvent.pointerDown(refund, { pointerType: "mouse", buttons: 1 });
    fireEvent.click(refund);
    await waitFor(() => expect(change.textContent).toContain(option));
    fireEvent.change(screen.getByLabelText("Amount (USD)"), {
      target: { value: "2.50" },
    });
    expect(screen.getByText(`${option}: $2.50`)).toBeTruthy();
    expect(screen.getByLabelText(reason)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: confirm })).toBeTruthy();
    expect(screen.getByRole("button", { name: button })).toBeTruthy();
  },
);

test.each(["0", "0.00", "-5", "1.234", "abc", "1e3", "12.", ".5x", "5 5"])(
  "refuses the invalid dollar amount %j before sending",
  async (typed) => {
    const fetchMock = show(vi.fn(), { ...gift, revision: 0, requests: [] });
    const amount = await screen.findByLabelText("Amount (USD)");
    fireEvent.change(amount, { target: { value: typed } });
    fireEvent.change(screen.getByLabelText("Request reason"), {
      target: { value: "Reviewed amount" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Confirm this request" }),
    );
    const submit = screen.getByRole("button", { name: "Submit for approval" });
    expect(submit).toHaveProperty("disabled", true);
    expect(amount.getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByText("Enter an amount above zero in USD, like 12.50."),
    ).toBeTruthy();
    const form = submit.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    expect(postedBodies(fetchMock)).toHaveLength(0);
  },
);

test("enforces the posted gift limit after converting to minor units", async () => {
  const fetchMock = show(vi.fn(), { ...gift, revision: 0, requests: [] });
  const amount = await screen.findByLabelText("Amount (USD)");
  fireEvent.change(amount, { target: { value: "9999999999999.99" } });
  expect(screen.getByText("Change amount: $9,999,999,999,999.99")).toBeTruthy();
  fireEvent.change(amount, { target: { value: "10000000000000" } });
  fireEvent.change(screen.getByLabelText("Request reason"), {
    target: { value: "Reviewed amount" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Confirm this request" }),
  );
  const submit = screen.getByRole("button", { name: "Submit for approval" });
  expect(submit).toHaveProperty("disabled", true);
  expect(
    screen.getByText("Enter an amount of $9,999,999,999,999.99 or less."),
  ).toBeTruthy();
  const form = submit.closest("form");
  assert.isNotNull(form);
  fireEvent.submit(form);
  expect(postedBodies(fetchMock)).toHaveLength(0);
});

test("uses the gift's own minor unit for a zero-decimal currency", async () => {
  const fetchMock = show(
    vi.fn(async () => Response.json({ id: requestId, status: "pending" })),
    { ...gift, currency: "jpy", revision: 0, requests: [] },
  );

  const amount = await screen.findByLabelText("Amount (JPY)");
  fireEvent.change(amount, { target: { value: "1.5" } });
  expect(
    screen.getByText("Enter an amount above zero in JPY, like 1250."),
  ).toBeTruthy();
  fireEvent.change(amount, { target: { value: "1250" } });
  expect(screen.getByText(/¥1,250/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Request reason"), {
    target: { value: "Reviewed amount" },
  });
  await tick("Confirm this request");
  fireEvent.click(screen.getByRole("button", { name: "Submit for approval" }));
  await screen.findByText("Request recorded.");
  expect(postedBodies(fetchMock)[0]).toMatchObject({
    proposal: { amountCents: 1250 },
  });
});

test("offers no decision on a pending request the viewer cannot decide", async () => {
  show(vi.fn(), {
    ...gift,
    requests: [{ ...gift.requests[0], canDecide: false }],
  });
  const request = within(await screen.findByRole("listitem"));
  expect(request.getByRole("status").textContent).toBe("Awaiting a decision.");
  expect(screen.queryByLabelText("Decision reason")).toBeNull();
  expect(
    screen.queryByRole("button", { name: /approve request|refuse request/i }),
  ).toBeNull();
});

test("shows pending amount requests in the gift's currency", async () => {
  show(vi.fn(), {
    ...gift,
    currency: "jpy",
    requests: [{ ...gift.requests[0], proposal: { amountCents: 250 } }],
  });
  expect((await screen.findByRole("listitem")).textContent).toContain(
    "Change amount · ¥250",
  );
});

test("names the unit before an amount is typed and blocks a currency without known minor units", async () => {
  show(vi.fn(), { ...gift, revision: 0, requests: [] });
  const amount = await screen.findByLabelText("Amount (USD)");
  expect(screen.getByText("Enter the amount in USD.")).toBeTruthy();
  expect(amount.getAttribute("aria-invalid")).toBe("false");
  cleanup();
  getQueryClient().clear();
  show(vi.fn(), { ...gift, currency: "xyz", revision: 0, requests: [] });
  await screen.findByLabelText("Amount (XYZ)");
  expect(
    screen.getByText("Amount changes are not available for XYZ gifts."),
  ).toBeTruthy();
});

const quiet = { ...gift, requests: [], revision: 0 };

const change = {
  id: nextId,
  at: "2026-12-01T15:00:00Z",
  kind: "amount_correction",
  deltaCents: null,
  lineNumber: null,
  fromFund: null,
  toFund: null,
  designation: null,
  anonymous: null,
  reason: null,
  author: null,
};

async function changeHistory() {
  return within(await screen.findByRole("region", { name: "Change history" }));
}

test("shows each change since posting with its amounts, reason and author, newest first", async () => {
  show(vi.fn(), {
    ...quiet,
    lines: [
      { id: giftId, number: 1 },
      { id: nextId, number: 2 },
    ],
    corrected: true,
    historyTruncated: false,
    originalAmountCents: 5000,
    history: [
      { ...change, id: "7", kind: "refund_reinstatement", deltaCents: 1050 },
      { ...change, id: "6", kind: "refund_reversal", deltaCents: -1050 },
      {
        ...change,
        id: "5",
        kind: "anonymity_correction",
        anonymous: true,
        reason: "Donor asked",
        author: null,
      },
      {
        ...change,
        id: "4",
        kind: "designation_correction",
        designation: "School roof",
        lineNumber: 2,
        reason: "Memo named the roof",
        author: "Ada Admin",
      },
      {
        ...change,
        id: "3",
        kind: "fund_correction",
        fromFund: "Water",
        toFund: "Education",
        lineNumber: 1,
        reason: "Donor chose Education",
        author: "Ada Admin",
      },
      { ...change, id: "2", kind: "dispute_reversal", deltaCents: -125 },
      {
        ...change,
        id: "1",
        deltaCents: -500,
        reason: "Bank showed 45",
        author: "Fay Ledger",
      },
    ],
  });
  const history = await changeHistory();

  const rows = history
    .getAllByRole("listitem")
    .map((row) => row.textContent ?? "");

  expect(rows).toHaveLength(7);
  expect(rows[6]).toContain("$50.00 → $45.00");
  expect(rows[6]).toContain("Bank showed 45");
  expect(rows[6]).toContain("Fay Ledger");
  expect(rows[6]).toContain("2026");
  expect(rows[5]).toContain("$45.00 → $43.75");
  expect(rows[5]).toContain("From the payment provider");
  expect(rows[5]).not.toContain("Name not available");
  expect(rows[4]).toContain("Water → Education");
  expect(rows[4]).toContain("Allocation 1");
  expect(rows[4]).not.toContain("$");
  expect(rows[3]).toContain("School roof");
  expect(rows[3]).toContain("Allocation 2");
  expect(rows[2]).toContain("Anonymous");
  expect(rows[2]).toContain("Name not available");
  expect(rows[1]).toContain("$43.75 → $33.25");
  expect(rows[1]).toContain("From the payment provider");
  expect(rows[0]).toContain("$33.25 → $43.75");
  expect(screen.getByText("No change requests.")).toBeTruthy();
});

test("voids an imported gift to zero and names a donor made visible again", async () => {
  show(vi.fn(), {
    ...quiet,
    imported: true,
    originalAmountCents: 1050,
    corrected: true,
    historyTruncated: false,
    history: [
      { ...change, id: "2", kind: "imported_void", deltaCents: -1050 },
      { ...change, id: "1", kind: "anonymity_correction", anonymous: false },
    ],
  });
  const [voided, visible] = (await changeHistory()).getAllByRole("listitem");
  expect(voided?.textContent).toContain("$10.50 → $0.00");
  expect(visible?.textContent).toContain("Named");
});

test("says a gift has not changed only when its history was read and is empty", async () => {
  show(vi.fn(), {
    ...quiet,
    history: [],
    historyTruncated: false,
    corrected: false,
    originalAmountCents: 5000,
  });
  expect(
    (await changeHistory()).getByText("No changes since posting."),
  ).toBeTruthy();
  expect(screen.getByText("No change requests.")).toBeTruthy();
});

test("points staff outside finance to finance when the gift was changed", async () => {
  show(vi.fn(), {
    ...quiet,
    history: null,
    historyTruncated: null,
    corrected: true,
    originalAmountCents: 5000,
  });
  expect(
    (await changeHistory()).getByText(
      "This gift was changed after posting. Finance can see the details.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText("No changes since posting.")).toBeNull();
});

test.each([
  ["an older server sends no history", {}],
  [
    "staff outside finance open a gift with no correction",
    {
      history: null,
      historyTruncated: null,
      corrected: false,
      originalAmountCents: 5000,
    },
  ],
])("leaves the change history out when %s", async (_case, answer) => {
  show(vi.fn(), { ...quiet, ...answer });
  await expect(screen.findByText("No change requests.")).resolves.toBeTruthy();
  expect(screen.queryByText("Change history")).toBeNull();
  expect(screen.queryByText("No changes since posting.")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("names a kind of change it does not know Other change", async () => {
  show(vi.fn(), {
    ...quiet,
    originalAmountCents: 5000,
    corrected: true,
    historyTruncated: false,
    history: [{ ...change, kind: "statement_reprint", reason: "Asked twice" }],
  });
  const [row] = (await changeHistory()).getAllByRole("listitem");
  expect(row?.textContent).toContain("Other change");
  expect(row?.textContent).toContain("Asked twice");
  expect(row?.textContent).not.toContain("statement_reprint");
});

test("shows signed amounts instead of running totals when older changes are left out", async () => {
  show(vi.fn(), {
    ...quiet,
    originalAmountCents: 5000,
    corrected: true,
    historyTruncated: true,
    history: [
      { ...change, id: "2", kind: "refund_reinstatement", deltaCents: 1050 },
      { ...change, id: "1", deltaCents: -500 },
    ],
  });
  const history = await changeHistory();
  const [returned, corrected] = history.getAllByRole("listitem");
  expect(returned?.textContent).toContain("+$10.50");
  expect(corrected?.textContent).toMatch(/[-\u2212]\$5\.00/u);
  expect(corrected?.textContent).not.toContain("→");
  expect(history.getByText("Showing the newest 2 changes.")).toBeTruthy();
});

test("says a fund name is not available when the answer holds none", async () => {
  show(vi.fn(), {
    ...quiet,
    originalAmountCents: 5000,
    corrected: true,
    historyTruncated: false,
    history: [
      {
        ...change,
        id: "2",
        kind: "fund_correction",
        toFund: "Education",
        lineNumber: 1,
      },
      { ...change, id: "1", kind: "designation_correction", lineNumber: 1 },
    ],
  });
  const [moved, labelled] = (await changeHistory()).getAllByRole("listitem");
  expect(moved?.textContent).toContain("Name not available → Education");
  expect(moved?.textContent).not.toContain("Allocation");
  expect(labelled?.textContent).toContain("Name not available");
});

test.each(["amount_correction", "refund"] as const)(
  "reads a %s amount in currency units: 12.00 is 1200 cents and 12.005 is refused",
  async (action) => {
    const confirmLabel =
      action === "refund" ? "Confirm this refund" : "Confirm this correction";

    const fetchMock = show(
      vi.fn(async () => Response.json({ id: requestId, status: "pending" })),
      {
        ...quiet,
        canRequest: false,
        canRefund: true,
        directActions: [action],
      },
    );

    const amount = await screen.findByLabelText("Amount (USD)");
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Reviewed amount" },
    });
    fireEvent.change(amount, { target: { value: "12.005" } });
    fireEvent.click(screen.getByRole("checkbox", { name: confirmLabel }));

    const submit = screen.getByRole("button", {
      name: action === "refund" ? "Queue refund" : "Apply correction",
    });

    const problem = screen.getByText(
      "Enter an amount above zero in USD, like 12.50.",
    );

    expect(amount.getAttribute("aria-invalid")).toBe("true");
    expect(amount.getAttribute("aria-describedby")).toBe(
      problem.closest("[id]")?.id,
    );
    expect(submit).toHaveProperty("disabled", true);
    const form = submit.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    expect(postedBodies(fetchMock)).toHaveLength(0);

    fireEvent.change(amount, { target: { value: "12.00" } });
    expect(amount.getAttribute("aria-invalid")).toBe("false");
    await tick(confirmLabel);
    fireEvent.click(submit);
    await screen.findByText("Request recorded.");
    expect(postedBodies(fetchMock)).toMatchObject([
      { action, proposal: { amountCents: 1200 } },
    ]);
  },
);

const governed = {
  ...gift,
  revision: 4,
  directActions: ["refund"],
  approval: {
    ownershipMode: "one_approver",
    stronger: [],
    suppressed: [],
    secondApproverAmountCents: 50_000,
    giftCents: 100_000,
    refundedCents: 30_000,
    canChange: true,
  },
};

const governedCorrection = {
  ...governed,
  directActions: ["amount_correction"],
  approval: { ...governed.approval, giftCents: 40_000, refundedCents: 0 },
};

async function chooseRefund(amountText: string) {
  const picker = await screen.findByLabelText("Proposed change");
  fireEvent.mouseDown(picker);
  const refund = await screen.findByRole("option", { name: "Refund gift" });
  fireEvent.pointerDown(refund, { pointerType: "mouse", buttons: 1 });
  fireEvent.click(refund);
  await waitFor(() => expect(picker.textContent).toContain("Refund gift"));
  fireEvent.change(screen.getByLabelText("Amount (USD)"), {
    target: { value: amountText },
  });
}

test("Finance can correct, refund and decide another person's request under the default policy", async () => {
  const actorCapabilities = resolveAssignmentCapabilities({
    tenantId: "finance-tenant",
    assignmentId: "finance-assignment",
    membershipRole: "staff",
    staffRole: "finance",
    isTenantAdmin: false,
  });

  const policy = resolveCorrectionApprovalPolicy(null);
  const actions = ["amount_correction", "refund"] as const;

  const canDecide = actorCapabilities.includes(
    "contributions.approve_corrections",
  );

  show(vi.fn(), {
    ...governed,
    canRefund: actorCapabilities.includes("contributions.run_refunds"),
    directActions: actions.filter(
      (actionType) =>
        !correctionRequiresApproval({ actionType, actorCapabilities, policy }),
    ),
    approval: {
      ...governed.approval,
      secondApproverAmountCents: null,
      canChange: false,
    },
    requests: [{ ...gift.requests[0], canDecide }],
  });

  await expect(
    screen.findByRole("button", { name: "Apply correction" }),
  ).resolves.toBeTruthy();
  expect(screen.getByRole("button", { name: "Approve request" })).toBeTruthy();
  await chooseRefund("12.50");
  expect(screen.getByRole("button", { name: "Queue refund" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /approval policy/ })).toBeNull();
});

test.each([
  ["200.00", "Queue refund", "Refund gift"],
  ["200.01", "Submit for approval", "Request refund"],
])(
  "counts what was already refunded: %s is sent as %s",
  async (amount, label, title) => {
    show(vi.fn(), governed);
    await chooseRefund(amount);

    expect(screen.getByRole("button", { name: label })).toBeTruthy();
    expect(screen.getByText(`${title}: $${amount}`)).toBeTruthy();
    expect(screen.getByLabelText("Proposed change").textContent).toContain(
      title,
    );
    expect(
      screen.getByText(
        "Refunds above $500.00 need a second approver. What was already refunded or is waiting to be refunded on this gift counts too. Up to $500.00, one approver is enough.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "See or change the approval policy" })
        .getAttribute("href"),
    ).toBe("/settings/approval-policy");
  },
);

test.each([
  ["500.00", "Apply correction"],
  ["500.01", "Submit for approval"],
])(
  "judges an amount correction by the larger amount: %s is sent as %s",
  async (proposed, label) => {
    show(vi.fn(), governedCorrection);
    fireEvent.change(await screen.findByLabelText("Amount (USD)"), {
      target: { value: proposed },
    });

    expect(screen.getByRole("button", { name: label })).toBeTruthy();
  },
);

test("sends a refund above the amount as a request, never as a direct refund", async () => {
  const fetcher = show(
    vi.fn(async () => Response.json({ id: nextId, status: "pending" })),
    governed,
  );

  await chooseRefund("200.01");
  fireEvent.change(screen.getByLabelText("Request reason"), {
    target: { value: "Donor asked" },
  });
  await tick("Confirm this request");
  fireEvent.click(screen.getByRole("button", { name: "Submit for approval" }));
  await screen.findByText("Request recorded.");

  const body = postedGiftBody(
    fetcher.mock.calls.find(([, init]) => init?.method === "POST")?.[1],
  );

  expect(body).toMatchObject({
    action: "refund",
    proposal: { amountCents: 20_001 },
  });
  expect(body).not.toHaveProperty("execute");
});

test("asks for a new confirmation when the policy turns a confirmed request into a direct refund", async () => {
  const fetcher = show(vi.fn(), governed);
  await chooseRefund("200.01");
  fireEvent.change(screen.getByLabelText("Request reason"), {
    target: { value: "Donor asked" },
  });
  await tick("Confirm this request");
  expect(
    screen
      .getByRole("button", { name: "Submit for approval" })
      .hasAttribute("disabled"),
  ).toBe(false);

  await act(async () => {
    getQueryClient().setQueriesData(
      { queryKey: ["posted-gift-requests"] },
      (known: typeof governed | undefined) =>
        known && {
          ...known,
          approval: { ...governed.approval, secondApproverAmountCents: null },
        },
    );
  });

  const refund = await screen.findByRole("button", { name: "Queue refund" });
  expect(screen.getByLabelText("Proposed change").textContent).toContain(
    "Refund gift",
  );
  expect(screen.getByText("Refund gift: $200.01")).toBeTruthy();
  const form = refund.closest("form");
  assert.isNotNull(form);
  expect(refund.hasAttribute("disabled")).toBe(true);
  expect(
    screen
      .getByRole("checkbox", { name: "Confirm this refund" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  fireEvent.submit(form);
  expect(postedBodies(fetcher)).toEqual([]);
});

test.each([
  {
    action: "refund",
    initialLimit: 60_000,
    refreshedLimit: 50_000,
    title: "Refund gift",
    reason: "Reason",
    confirm: "Confirm this refund",
    button: "Queue refund",
    pending: "Queueing refund…",
    execute: true,
  },
  {
    action: "refund",
    initialLimit: 50_000,
    refreshedLimit: 60_000,
    title: "Request refund",
    reason: "Request reason",
    confirm: "Confirm this request",
    button: "Submit for approval",
    pending: "Submitting request…",
    execute: undefined,
  },
  {
    action: "amount_correction",
    initialLimit: 60_000,
    refreshedLimit: 50_000,
    title: "Change amount",
    reason: "Reason",
    confirm: "Confirm this correction",
    button: "Apply correction",
    pending: "Applying correction…",
    execute: true,
  },
  {
    action: "amount_correction",
    initialLimit: 50_000,
    refreshedLimit: 60_000,
    title: "Change amount",
    reason: "Request reason",
    confirm: "Confirm this request",
    button: "Submit for approval",
    pending: "Submitting request…",
    execute: undefined,
  },
])(
  "keeps the original $button wording and command when retrying $action after a policy change",
  async ({
    action,
    initialLimit,
    refreshedLimit,
    title,
    reason,
    confirm,
    button,
    pending,
    execute,
  }) => {
    const retry = delayed();
    const refund = action === "refund";
    const view = refund ? governed : governedCorrection;
    const amount = refund ? "200.01" : "550.00";
    const rule = refund ? /Refunds above/ : /Amount corrections above/;
    const directStatus = refund ? "queued" : "applied";

    const approval = {
      ...view.approval,
      secondApproverAmountCents: initialLimit,
    };

    const write = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({}, { status: 500 }))
      .mockImplementationOnce(retry.write);

    const fetcher = show(write, { ...view, approval, requests: [] });

    if (refund) {
      await chooseRefund(amount);
    } else {
      fireEvent.change(await screen.findByLabelText("Amount (USD)"), {
        target: { value: amount },
      });
    }

    fireEvent.change(screen.getByLabelText(reason), {
      target: { value: "Donor asked" },
    });
    await tick(confirm);
    const submit = screen.getByRole("button", { name: button });
    approval.secondApproverAmountCents = refreshedLimit;
    fireEvent.click(submit);
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /could not confirm/i,
    );
    expect(screen.getByText(rule).textContent).toContain(
      `$${refreshedLimit / 100}.00`,
    );
    expect(submit).toHaveProperty("disabled", false);
    expect.soft(submit.textContent).toBe(button);
    expect
      .soft(screen.getByLabelText("Proposed change").textContent)
      .toContain(title);
    expect.soft(screen.queryByText(`${title}: $${amount}`)).toBeTruthy();
    expect.soft(screen.queryByLabelText(reason)).toBeTruthy();
    expect.soft(screen.queryByRole("checkbox", { name: confirm })).toBeTruthy();
    fireEvent.click(submit);
    await waitFor(() => expect(submit).toHaveProperty("disabled", true));
    const commands = postedBodies(fetcher);
    const [original] = commands;
    assert.isDefined(original);
    assert("key" in original);
    expect(original.key).toBeTypeOf("string");
    expect(original).toMatchObject({
      giftId,
      action,
      proposal: { amountCents: refund ? 20_001 : 55_000 },
      reason: "Donor asked",
      confirmed: true,
      revision: 4,
    });
    expect("execute" in original ? original.execute : undefined).toBe(execute);
    expect(commands).toEqual([original, original]);
    expect.soft(submit.textContent).toBe(pending);
    expect.soft(screen.getByRole("status").textContent).toBe(pending);
    await act(async () =>
      retry.finish(
        Response.json({
          id: requestId,
          status: execute ? directStatus : "pending",
        }),
      ),
    );
  },
);

test("tells a person who can neither act nor ask what to do, and who can change the rule", async () => {
  show(vi.fn(), {
    ...governed,
    canRequest: false,
    approval: { ...governed.approval, canChange: false },
  });
  fireEvent.change(await screen.findByLabelText("Amount (USD)"), {
    target: { value: "300" },
  });
  fireEvent.change(screen.getByLabelText("Request reason"), {
    target: { value: "Donor asked" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Confirm this request" }),
  );

  expect(screen.getByText(/Ask a colleague who can/)).toBeTruthy();
  expect(
    screen.getByText(/An administrator can change this under Administration/),
  ).toBeTruthy();
  expect(screen.queryByRole("link", { name: /approval policy/ })).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Submit for approval" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

const spent = {
  ...governed,
  directActions: ["amount_correction", "anonymity_correction", "refund"],
  approval: { ...governed.approval, giftCents: 0, refundedCents: 0 },
};

test.each([
  {
    imported: true,
    sentence: "This gift was voided, so it can’t be changed.",
  },
  {
    imported: false,
    sentence:
      "This gift was refunded or reversed in full, so it can’t be changed.",
  },
])(
  "offers no change on a gift with nothing left and says why (imported: $imported)",
  async ({ imported, sentence }) => {
    show(vi.fn(), { ...spent, imported, requests: [] });

    await expect(screen.findByText(sentence)).resolves.toBeTruthy();
    expect(screen.queryByLabelText("Proposed change")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  },
);

test("lets an approver only refuse a request that waits on a voided gift", async () => {
  const fetcher = show(
    vi.fn(async () => Response.json({ id: requestId, status: "refused" })),
    { ...spent, imported: true },
  );

  await fillDecision();
  expect(screen.queryByRole("button", { name: "Approve request" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Refuse request" }));

  await waitFor(() => {
    const sent = fetcher.mock.calls.find(
      ([, init]) => init?.method === "PATCH",
    );

    expect(postedGiftBody(sent?.[1])).toMatchObject({
      requestId,
      decision: "reject",
    });
  });
});

const CHANGED =
  "This gift changed after this request was made, so this request can’t be approved.";

const staleRequest = {
  ...gift.requests[0],
  reason: "Asked before the change",
  giftChanged: true,
};

test("lets an approver only refuse a request made before the gift changed, and still approve a current one", async () => {
  const fetcher = show(
    vi.fn(async () => Response.json({ id: requestId, status: "refused" })),
    {
      ...governed,
      requests: [
        staleRequest,
        {
          ...gift.requests[0],
          id: nextId,
          reason: "Asked after the change",
          giftChanged: false,
        },
      ],
    },
  );

  const [stale, current] = await screen.findAllByRole("listitem");
  assert(stale && current);
  expect(stale.textContent).toContain("Asked before the change");
  expect(
    within(stale).getByText(
      `${CHANGED} Refuse it, and ask for a new request if the change is still needed.`,
    ),
  ).toBeTruthy();
  expect(
    within(stale)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Refuse request"]);
  expect(current.textContent).not.toContain("This gift changed");
  expect(
    within(current)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Approve request", "Refuse request"]);
  expect(screen.getByLabelText("Proposed change")).toBeTruthy();

  fireEvent.change(within(stale).getByLabelText("Decision reason"), {
    target: { value: "The gift changed" },
  });
  fireEvent.click(
    within(stale).getByRole("checkbox", { name: "Confirm this decision" }),
  );
  fireEvent.click(
    within(stale).getByRole("button", { name: "Refuse request" }),
  );

  await expect(
    within(stale).findByText("Request refused. Gift unchanged."),
  ).resolves.toBeTruthy();
  expect(stale.textContent).not.toContain("This gift changed");
  const sent = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(postedGiftBody(sent?.[1])).toMatchObject({
    requestId,
    decision: "reject",
  });
});

test("tells the person who asked to send a new request once the gift changed", async () => {
  show(vi.fn(), {
    ...governed,
    requests: [{ ...staleRequest, canDecide: false }],
  });

  const stale = await screen.findByRole("listitem");
  expect(
    within(stale).getByText(
      `${CHANGED} Send a new request if the change is still needed.`,
    ),
  ).toBeTruthy();
  expect(within(stale).queryByRole("button")).toBeNull();
});

test("asks for no new request on a voided gift", async () => {
  show(vi.fn(), { ...spent, imported: true, requests: [staleRequest] });

  await expect(
    screen.findByText("This gift was voided, so it can’t be changed."),
  ).resolves.toBeTruthy();
  expect(screen.queryByText(/new request/)).toBeNull();
  expect(screen.getByRole("button", { name: "Refuse request" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Approve request" })).toBeNull();
});

test.each([
  [409, "Changed"],
  [
    400,
    "This gift was paid online. The donor paid $100.00 and got $5.00 back, so the amount can't be higher than $95.00.",
  ],
] as const)(
  "refreshes once and keeps the reason when approval is refused with %i",
  async (status, error) => {
    let reads = 0;
    stubFetch(
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PATCH") {
          return Response.json({ error }, { status });
        }

        reads += 1;

        return Response.json({
          ...governed,
          requests: [{ ...staleRequest, giftChanged: reads > 1 }],
        });
      }),
    );
    render(panel(giftId));
    await fillDecision();
    const row = within(screen.getByRole("listitem"));
    expect(
      row.getByText(/This gift shows \$25.00 instead of \$100.00/),
    ).toBeTruthy();
    expect(screen.queryByText(/This gift changed/)).toBeNull();
    fireEvent.click(row.getByRole("button", { name: "Approve request" }));
    await expect(row.findByText(/This gift changed/)).resolves.toBeTruthy();
    expect(row.getByRole("alert").textContent).toContain(error);
    expect(
      row.queryByText(/This gift shows \$25.00 instead of \$100.00/),
    ).toBeNull();
    expect(row.queryByRole("button", { name: "Approve request" })).toBeNull();
    expect(
      row
        .getByRole("button", { name: "Refuse request" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(reads).toBe(2);
  },
);

test.each(["network", "server"])(
  "keeps the same decision ready to retry after a %s failure",
  async (failure) => {
    const write = vi.fn(async () => {
      if (failure === "network") {
        throw new Error("Offline");
      }

      return Response.json({ error: "Unavailable" }, { status: 503 });
    });

    const fetcher = show(write);
    await fillDecision();
    const approve = screen.getByRole("button", { name: "Approve request" });
    fireEvent.click(approve);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Retry the same decision.",
    );
    expect(approve).toHaveProperty("disabled", false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledOnce();
  },
);

test("puts the reason in place of the form once a void is applied", async () => {
  const live = { ...spent, imported: true, requests: [], canRefund: false };
  let voided = false;

  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      voided = true;

      return Response.json({ id: requestId, status: "applied" });
    }

    return Response.json({
      ...live,
      directActions: ["imported_void"],
      canRequest: false,
      approval: { ...live.approval, giftCents: voided ? 0 : 1050 },
    });
  });

  stubFetch(fetcher);
  render(panel(giftId));

  fireEvent.change(await screen.findByLabelText("Reason"), {
    target: { value: "Listed twice in the file" },
  });
  await tick("Confirm this correction");
  expect(screen.queryByText(/so it can’t be changed/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Apply correction" }));

  await expect(
    screen.findByText("This gift was voided, so it can’t be changed."),
  ).resolves.toBeTruthy();
  expect(screen.queryByRole("button", { name: "Apply correction" })).toBeNull();
});
