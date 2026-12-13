/** @vitest-environment jsdom */
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PostedGiftApprovalPanel } from "../../../../../apps/admin/app/(app)/contributions/posted-gift-approval-panel";

const giftId = "10000000-0000-4000-8000-000000000001";
const requestId = "10000000-0000-4000-8000-000000000002";
const nextId = "10000000-0000-4000-8000-000000000003";

const gift = {
  giftId,
  currency: "USD",
  imported: false,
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

function show(write: () => Promise<Response>, read: unknown = gift) {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST" || init?.method === "PATCH"
      ? write()
      : Response.json(read),
  );

  vi.stubGlobal("fetch", fetcher);
  render(panel(giftId));

  return fetcher;
}

function delayed() {
  let finish!: (value: Response) => void;

  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });

  return { write: vi.fn(() => response), finish };
}

async function fillRequest() {
  const amount = await screen.findByLabelText("Amount in cents");
  fireEvent.change(amount, { target: { value: "250" } });
  fireEvent.change(screen.getByLabelText("Request reason"), {
    target: { value: "Check amount" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Confirm this request" }),
  );

  return screen.getByRole("button", { name: "Submit for approval" });
}

async function fillDecision() {
  fireEvent.change(await screen.findByLabelText("Decision reason"), {
    target: { value: "Checked the amount" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Confirm this decision" }),
  );
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

it.each([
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

it("renders a hyphenless proposal fund ID as Selected fund alongside the other requests", async () => {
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

it.each(["request", "decision"])(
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

    if (kind === "request") {
      expect(screen.getByLabelText("Request reason")).toHaveProperty(
        "value",
        "Check amount",
      );
    }
  },
);

it.each([
  [200, "Could not confirm whether the request was saved."],
  [502, "Could not save the request."],
] as const)(
  "refreshes the saved request and keeps the draft after a %i unconfirmed POST",
  async (status, message) => {
    const refresh = delayed();

    const read = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...gift, requests: [] }))
      .mockImplementation(refresh.write);

    vi.stubGlobal("fetch", (_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST"
        ? Promise.resolve(Response.json({}, { status }))
        : read(),
    );
    render(panel(giftId));
    const submit = await fillRequest();
    fireEvent.click(submit);
    await waitFor(() => expect(refresh.write).toHaveBeenCalledTimes(1));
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
    expect(screen.getByLabelText("Amount in cents")).toHaveProperty(
      "value",
      "250",
    );
  },
);

it("locks the draft and sends only once until the request settles", async () => {
  const gate = delayed();
  show(gate.write);
  const submit = await fillRequest();
  const form = submit.closest("form")!;
  fireEvent.submit(form);
  await waitFor(() => expect(gate.write).toHaveBeenCalledTimes(1));
  const reason = screen.getByLabelText("Request reason");

  for (const field of [
    reason,
    screen.getByLabelText("Amount in cents"),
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
  expect(gate.write).toHaveBeenCalledTimes(1);
  await act(async () =>
    gate.finish(Response.json({ id: requestId, status: "pending" })),
  );
  await expect(screen.findByText("Request recorded.")).resolves.toBeTruthy();
});

it.each(["Approve request", "Refuse request"])(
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
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () =>
      gate.finish(
        Response.json({ error: "Decision refused." }, { status: 403 }),
      ),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Decision refused.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    await expect(screen.findByText("Request approved.")).resolves.toBeTruthy();
    expect(write).toHaveBeenCalledTimes(2);
  },
);

it.each(["submit", "approve", "refuse"])(
  "announces a pending %s and labels the pressed button",
  async (kind) => {
    const gate = delayed();
    show(gate.write);
    let button;

    if (kind === "submit") {
      button = await fillRequest();
    } else {
      await fillDecision();
      button = screen.getByRole("button", {
        name: kind === "approve" ? "Approve request" : "Refuse request",
      });
    }

    fireEvent.click(button);

    const pending =
      kind === "submit"
        ? /submitting/i
        : kind === "approve"
          ? /approving/i
          : /refusing/i;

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

it.each(["request", "decision"])(
  "refetches the original gift's requests when a %s succeeds after switching gifts",
  async (kind) => {
    const gate = delayed();
    const readOriginal = vi.fn(() => Response.json(gift));

    const readNext = vi.fn(() =>
      Response.json({ ...gift, giftId: nextId, requests: [] }),
    );

    vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST" || init?.method === "PATCH") {
        return gate.write();
      }

      return String(url).includes(nextId) ? readNext() : readOriginal();
    });

    const view = render(panel(giftId));

    if (kind === "request") {
      fireEvent.click(await fillRequest());
    } else {
      await fillDecision();
      fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    }

    await waitFor(() => expect(gate.write).toHaveBeenCalledTimes(1));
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
    expect(readNext).toHaveBeenCalledTimes(1);
  },
);

it("preserves the newly opened gift's draft when a previous gift's send finishes", async () => {
  const gate = delayed();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST"
        ? gate.write()
        : Response.json({
            ...gift,
            giftId: String(url).includes(nextId) ? nextId : giftId,
          }),
    ),
  );
  const view = render(panel(nextId));
  await screen.findByLabelText("Amount in cents");
  view.rerender(panel(giftId));
  fireEvent.click(await fillRequest());
  await waitFor(() => expect(gate.write).toHaveBeenCalledTimes(1));
  view.rerender(panel(nextId));
  const reason = await screen.findByLabelText("Request reason");
  fireEvent.change(reason, { target: { value: "Review the second gift" } });
  await act(async () =>
    gate.finish(Response.json({ id: requestId, status: "pending" })),
  );
  expect(reason).toHaveProperty("value", "Review the second gift");
  expect(screen.queryByText("Request recorded.")).toBeNull();
});
