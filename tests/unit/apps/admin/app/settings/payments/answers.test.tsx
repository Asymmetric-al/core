// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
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
import { toast } from "sonner";
import PaymentAccountsPage from "../../../../../../../apps/admin/app/(app)/settings/payments/page-client";
import { forgetUnconfirmedWrites } from "../../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  loadDocument: vi.fn(),
}));

const UNREAD =
  "Payment accounts couldn’t be read. Reload the page to try again.";

const entity = {
  id: "00000000-0000-0000-0000-000000000010",
  name: "GiveHope Organization",
  legal_name: "GiveHope Organization",
  country_code: "US",
  currency: "usd",
  tax_id: null,
  tax_time_zone: null,
  currentBinding: null,
  bindings: [],
  openIntent: null,
};

const accounts = (legalEntities: unknown[]) => ({
  tenantId: "00000000-0000-0000-0000-000000000001",
  livemode: false,
  configured: true,
  liveModeRefused: false,
  legalEntities,
  requestId: "request-1",
});

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "content-type": "application/json" },
  });

const unexpected: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(toast, "success");
  vi.spyOn(toast, "error");
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation((path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const operation = `${method} ${path}`;

    unexpected.push(operation);
    throw new Error(operation);
  });
  vi.stubGlobal("fetch", mocks.fetch);
  window.history.replaceState({}, "", "/settings/payments");
  vi.stubGlobal(
    "location",
    Object.assign(new URL(window.location.href), {
      assign: mocks.loadDocument,
    }),
  );
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  forgetUnconfirmedWrites();

  if (unexpected.length > 0) {
    throw new Error(unexpected.splice(0).join(", "));
  }
});

async function startOnboarding() {
  await screen.findByText("GiveHope Organization");
  fireEvent.change(screen.getByLabelText("Audit reason"), {
    target: { value: "Connect the account" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: /start stripe onboarding/i }),
  );
}

const UNKNOWN_CHANGE =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

const UNKNOWN_ONBOARDING =
  "Stripe onboarding may have started, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

const cutOff = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "content-type": "application/json" },
  });

function heldRead() {
  let answer: (response: Response) => void = () => {};

  const promise = new Promise<Response>((resolve) => {
    answer = resolve;
  });

  return { promise, answer: (response: Response) => answer(response) };
}

function unavailable(element: HTMLElement) {
  return (
    ("disabled" in element && element.disabled === true) ||
    element.getAttribute("aria-disabled") === "true"
  );
}

const onboardingIntent = {
  intent_id: "00000000-0000-0000-0000-000000000099",
  tenant_id: "00000000-0000-0000-0000-000000000001",
  legal_entity_id: entity.id,
  livemode: false,
  version: 1,
  status: "open",
  provider_account_id: null,
  binding_id: null,
  binding_status: null,
  created_at: "2026-12-05T00:00:00.000Z",
  replayed: false,
};

const V2_ACCOUNT_LINK = "https://accounts.stripe.com/r/acct_test123#alu_test";

const onboarding = (
  overrides:
    | { onboardingUrl: string }
    | { intent: { id: string; replayed: boolean }; expiresAt: number },
) => ({
  intent: onboardingIntent,
  providerAccountId: "acct_test123",
  onboardingUrl: V2_ACCOUNT_LINK,
  expiresAt: "2026-12-05T00:15:00.000Z",
  requestId: "request-2",
  ...overrides,
});

const pendingBinding = {
  id: "binding-1",
  version: 1,
  status: "pending",
  provider_account_ref: "acct_test123",
  livemode: false,
  activated_at: null,
  restricted_at: null,
  disconnected_at: null,
  created_at: "2026-12-05T00:00:00.000Z",
  updated_at: "2026-12-05T00:00:00.000Z",
};

const taxIdReceipt = (overrides: { legal_entity_id?: string } = {}) => ({
  result: {
    tenant_id: "00000000-0000-0000-0000-000000000001",
    legal_entity_id: entity.id,
    country_code: "US",
    has_tax_id: true,
    changed: true,
    ...overrides,
  },
  requestId: "request-3",
});

function taxIdField() {
  const field = screen.getByLabelText("Tax identifier");
  assert.instanceOf(field, HTMLInputElement);

  return field;
}

async function saveTaxId(value: string) {
  await screen.findByText("GiveHope Organization");
  fireEvent.change(screen.getByLabelText("Tax identifier"), {
    target: { value },
  });
  fireEvent.change(screen.getByLabelText("Tax ID audit reason"), {
    target: { value: "Recorded the determination letter" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save tax ID" }));
}

type Answer = () => Promise<Response>;

const throwsAfterSending: Answer = async () => {
  throw new TypeError("Failed to fetch");
};

describe("a payment account write whose outcome is unknown is never offered again until what is stored has been read (rule A)", () => {
  const onboardingUnknown: [string, Answer][] = [
    ["an answer cut off", async () => cutOff('{"intent":', 201)],
    ["a request that threw after it was sent", throwsAfterSending],
    [
      "a server failure",
      async () => json({ error: "Stripe timed out after the account" }, 502),
    ],
    [
      "an onboarding address that is not https",
      // oxlint-disable-next-line no-script-url -- AL-2728: A script URL in the onboarding response must trigger a reread without navigating.
      async () => json(onboarding({ onboardingUrl: "javascript:alert(1)" })),
    ],
    [
      "an onboarding address over plain http",
      async () =>
        json(
          onboarding({ onboardingUrl: "http://connect.stripe.com/setup/x" }),
        ),
    ],
    [
      "an onboarding address on a host that is not Stripe's account-link host",
      async () =>
        json(onboarding({ onboardingUrl: "https://evil.example/setup/x" })),
    ],
    [
      "an onboarding address on a host that only begins like Stripe's",
      async () =>
        json(
          onboarding({
            onboardingUrl: "https://connect.stripe.com.evil.example/setup/x",
          }),
        ),
    ],
    [
      "an onboarding address that names Stripe's host only as its user",
      async () =>
        json(
          onboarding({
            onboardingUrl: "https://connect.stripe.com@evil.example/setup/x",
          }),
        ),
    ],
    [
      "an onboarding address on Stripe's host at another port",
      async () =>
        json(
          onboarding({
            onboardingUrl: "https://connect.stripe.com:8443/setup/x",
          }),
        ),
    ],
    [
      "an intent without its intent_id and an expiry that is not text",
      async () =>
        json(
          onboarding({
            intent: { id: onboardingIntent.intent_id, replayed: false },
            expiresAt: 1_893_456_000,
          }),
        ),
    ],
  ];

  it.each(onboardingUnknown)(
    "after %s, never navigates, reads again at once, and keeps onboarding unavailable until that read succeeds",
    async (_, answer) => {
      const reread = heldRead();
      mocks.fetch
        .mockResolvedValueOnce(json(accounts([entity])))
        .mockImplementationOnce(answer)
        .mockReturnValueOnce(reread.promise);
      render(<PaymentAccountsPage />);
      await startOnboarding();

      await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
      expect(mocks.fetch.mock.calls[2]).toEqual([
        "/api/admin/payment-accounts",
        expect.objectContaining({ method: "GET" }),
      ]);
      expect(mocks.loadDocument).not.toHaveBeenCalled();
      expect(
        unavailable(
          screen.getByRole("button", { name: /start stripe onboarding/i }),
        ),
      ).toBe(true);
      expect(toast.error).toHaveBeenCalledWith(
        "Stripe onboarding may have started",
        {
          description: UNKNOWN_ONBOARDING,
        },
      );
      expect(screen.queryAllByText(/Failed to fetch|timed out/)).toHaveLength(
        0,
      );

      reread.answer(
        json(accounts([{ ...entity, currentBinding: pendingBinding }])),
      );

      await expect(
        screen.findByText("Onboarding pending (v1)"),
      ).resolves.toBeTruthy();
      await waitFor(() =>
        expect(
          unavailable(
            screen.getByRole("button", {
              name: /continue stripe onboarding/i,
            }),
          ),
        ).toBe(false),
      );
      expect(mocks.loadDocument).not.toHaveBeenCalled();
    },
  );

  it("leaves onboarding available after a definite refusal the route sent", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json({ error: "Enter a reason." }, 400));
    render(<PaymentAccountsPage />);
    await startOnboarding();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Unable to start Stripe onboarding",
        {
          description: "Enter a reason.",
        },
      ),
    );
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(
      unavailable(
        screen.getByRole("button", { name: /start stripe onboarding/i }),
      ),
    ).toBe(false);
  });

  it.each([
    ["v2, which the route calls", V2_ACCOUNT_LINK],
    ["v1", "https://connect.stripe.com/setup/c/acct_test123/test-link"],
  ])(
    "navigates to an account link on the host Stripe documents for %s, as the route sends it",
    async (_, onboardingUrl) => {
      mocks.fetch
        .mockResolvedValueOnce(json(accounts([entity])))
        .mockResolvedValueOnce(json(onboarding({ onboardingUrl }), 201));
      render(<PaymentAccountsPage />);
      await startOnboarding();

      await waitFor(() =>
        expect(mocks.loadDocument).toHaveBeenCalledWith(onboardingUrl),
      );
    },
  );

  const taxIdUnknown: [string, Answer][] = [
    ["an answer cut off", async () => cutOff('{"result":')],
    ["an empty answer", async () => json({})],
    [
      "a receipt for another legal entity",
      async () =>
        json(
          taxIdReceipt({
            legal_entity_id: "00000000-0000-0000-0000-000000000077",
          }),
        ),
    ],
    ["a request that threw after it was sent", throwsAfterSending],
    [
      "a server failure",
      async () => json({ error: "Failed to update legal entity tax ID." }, 500),
    ],
  ];

  it.each(taxIdUnknown)(
    "after %s, never says saved, reads again at once, shows what is stored, and keeps the save unavailable until that read succeeds",
    async (_, answer) => {
      const reread = heldRead();
      mocks.fetch
        .mockResolvedValueOnce(
          json(accounts([{ ...entity, tax_id: "11-1111111" }])),
        )
        .mockImplementationOnce(answer)
        .mockReturnValueOnce(reread.promise);
      render(<PaymentAccountsPage />);
      await saveTaxId("98-7654321");

      await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
      expect(mocks.fetch.mock.calls[2]).toEqual([
        "/api/admin/payment-accounts",
        expect.objectContaining({ method: "GET" }),
      ]);
      expect(
        unavailable(screen.getByRole("button", { name: "Save tax ID" })),
      ).toBe(true);
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(
        "Tax identifier may have been saved",
        {
          description: UNKNOWN_CHANGE,
        },
      );
      expect(screen.getByText(UNKNOWN_CHANGE)).toBeTruthy();
      expect(
        screen.queryAllByText(/Failed to fetch|Failed to update/),
      ).toHaveLength(0);

      reread.answer(json(accounts([{ ...entity, tax_id: "11-1111111" }])));

      await waitFor(() =>
        expect(
          unavailable(screen.getByRole("button", { name: "Save tax ID" })),
        ).toBe(false),
      );
      expect(taxIdField().value).toBe("11-1111111");
    },
  );

  it("after the route's receipt, says saved and shows the identifier that is stored, read again", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json(taxIdReceipt()))
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, tax_id: "98-7654321" }])),
      );
    render(<PaymentAccountsPage />);
    await saveTaxId("98-7654321 ");

    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(taxIdField().value).toBe("98-7654321"));
    expect(toast.success).toHaveBeenCalledWith(
      "Tax identifier saved",
      expect.anything(),
    );
    expect(
      unavailable(screen.getByRole("button", { name: "Save tax ID" })),
    ).toBe(false);
  });

  it("keeps a correction typed while the read after a saved tax ID is pending, never putting the stored value over it (claim 5)", async () => {
    const read = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json(taxIdReceipt()))
      .mockReturnValueOnce(read.promise);
    render(<PaymentAccountsPage />);
    await saveTaxId("98-7654321");
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    const field = taxIdField();
    await waitFor(() => expect(field.disabled).toBe(false));
    fireEvent.change(field, { target: { value: "98-7654322" } });

    await act(async () => {
      read.answer(json(accounts([{ ...entity, tax_id: "98-7654321" }])));
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(field.value).toBe("98-7654322");
  });

  it("keeps a correction typed while an unconfirmed save is read again, once that read releases the save (claim 5)", async () => {
    const read = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, tax_id: "11-1111111" }])),
      )
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockReturnValueOnce(read.promise);
    render(<PaymentAccountsPage />);
    await saveTaxId("98-7654321");
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    const field = taxIdField();
    await waitFor(() => expect(field.disabled).toBe(false));
    fireEvent.change(field, { target: { value: "98-7654322" } });

    read.answer(json(accounts([{ ...entity, tax_id: "11-1111111" }])));

    await waitFor(() =>
      expect(
        unavailable(screen.getByRole("button", { name: "Save tax ID" })),
      ).toBe(false),
    );
    expect(field.value).toBe("98-7654322");
  });

  const canada = {
    ...entity,
    id: "00000000-0000-0000-0000-000000000020",
    name: "GiveHope Canada",
    legal_name: "GiveHope Canada",
    country_code: "CA",
    currency: "cad",
  };

  it("keeps the first entity's onboarding unavailable while its request is in flight, whatever happens to a second entity's (note 8)", async () => {
    const first = heldRead();
    const second = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity, canada])))
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<PaymentAccountsPage />);
    await screen.findByText("GiveHope Canada");
    const reasons = screen.getAllByLabelText("Audit reason");
    const reason = reasons[0];
    assert.isDefined(reason);
    fireEvent.change(reason, { target: { value: "Connect the US" } });
    const reason1 = reasons[1];
    assert.isDefined(reason1);
    fireEvent.change(reason1, { target: { value: "Connect Canada" } });

    const starts = screen.getAllByRole("button", {
      name: /start stripe onboarding/i,
    });

    const start = starts[0];
    assert.isDefined(start);
    fireEvent.click(start);
    const start1 = starts[1];
    assert.isDefined(start1);
    fireEvent.click(start1);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));

    second.answer(json({ error: "Enter a reason." }, 400));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Unable to start Stripe onboarding",
        {
          description: "Enter a reason.",
        },
      ),
    );
    expect(unavailable(start)).toBe(true);
    expect(unavailable(start1)).toBe(false);
  });

  it("keeps the first entity's tax ID save unavailable while its request is in flight, whatever happens to a second entity's (note 8)", async () => {
    const first = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity, canada])))
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(json({ error: "Enter a valid tax ID." }, 400));
    render(<PaymentAccountsPage />);
    await screen.findByText("GiveHope Canada");
    const taxIds = screen.getAllByLabelText("Tax identifier");
    const reasons = screen.getAllByLabelText("Tax ID audit reason");
    const saves = screen.getAllByRole("button", { name: "Save tax ID" });

    for (const index of [0, 1]) {
      const taxId = taxIds[index];
      assert.isDefined(taxId);
      fireEvent.change(taxId, { target: { value: "98-7654321" } });
      const reason2 = reasons[index];
      assert.isDefined(reason2);
      fireEvent.change(reason2, {
        target: { value: "Recorded the determination letter" },
      });
    }

    const save = saves[0];
    assert.isDefined(save);
    fireEvent.click(save);
    const save1 = saves[1];
    assert.isDefined(save1);
    fireEvent.click(save1);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Unable to save tax identifier",
        {
          description: "Enter a valid tax ID.",
        },
      ),
    );
    expect(unavailable(save)).toBe(true);
    expect(unavailable(save1)).toBe(false);
  });

  it("shows each entity's stored tax identifier once one read newer than both unconfirmed saves releases them (note 11)", async () => {
    const firstRead = heldRead();
    const secondRead = heldRead();

    const stored = accounts([
      { ...entity, tax_id: "11-1111111" },
      { ...canada, tax_id: "22-2222222" },
    ]);

    mocks.fetch
      .mockResolvedValueOnce(json(stored))
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockReturnValueOnce(firstRead.promise)
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockReturnValueOnce(secondRead.promise);
    render(<PaymentAccountsPage />);
    await screen.findByText("GiveHope Canada");

    const taxIds = screen.getAllByLabelText("Tax identifier").map((field) => {
      assert.instanceOf(field, HTMLInputElement);

      return field;
    });

    const reasons = screen.getAllByLabelText("Tax ID audit reason");
    const saves = screen.getAllByRole("button", { name: "Save tax ID" });

    const taxId1 = taxIds[0];
    assert.isDefined(taxId1);
    fireEvent.change(taxId1, { target: { value: "98-0000001" } });
    const reason3 = reasons[0];
    assert.isDefined(reason3);
    fireEvent.change(reason3, { target: { value: "Letter for the US" } });
    const save2 = saves[0];
    assert.isDefined(save2);
    fireEvent.click(save2);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    const taxId2 = taxIds[1];
    assert.isDefined(taxId2);
    fireEvent.change(taxId2, { target: { value: "98-0000002" } });
    const reason4 = reasons[1];
    assert.isDefined(reason4);
    fireEvent.change(reason4, { target: { value: "Letter for Canada" } });
    const save3 = saves[1];
    assert.isDefined(save3);
    fireEvent.click(save3);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(5));

    secondRead.answer(json(stored));

    await waitFor(() => expect(taxId1.value).toBe("11-1111111"));
    const taxId3 = taxIds[1];
    assert.isDefined(taxId3);
    expect(taxId3.value).toBe("22-2222222");
    await waitFor(() => expect(unavailable(save2)).toBe(false));
    expect(unavailable(save3)).toBe(false);
  });

  it("keeps saying a save is unconfirmed when the read after it fails, and offers to read again there (notes 5 and 18)", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([{ ...entity, tax_id: null }])))
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockResolvedValueOnce(json({ error: "Accounts are unavailable." }, 503))
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, tax_id: "98-7654321" }])),
      );
    render(<PaymentAccountsPage />);
    await saveTaxId("98-7654321");

    await expect(
      screen.findByText("Accounts are unavailable."),
    ).resolves.toBeTruthy();
    expect(screen.getByText(UNKNOWN_CHANGE)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(taxIdField().value).toBe("98-7654321"));
    expect(screen.queryByText(UNKNOWN_CHANGE)).toBeNull();
    expect(
      unavailable(screen.getByRole("button", { name: "Save tax ID" })),
    ).toBe(false);
  });

  it("keeps a save unconfirmed when a read that succeeds arrives after a newer one that failed, since the screen shows the newer", async () => {
    const older = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([{ ...entity, tax_id: null }])))
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce(json({ error: "Accounts are unavailable." }, 503));
    render(<PaymentAccountsPage />);
    await saveTaxId("98-7654321");
    await expect(screen.findByText(UNKNOWN_CHANGE)).resolves.toBeTruthy();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await expect(
      screen.findByText("Accounts are unavailable."),
    ).resolves.toBeTruthy();

    await act(async () => {
      older.answer(json(accounts([{ ...entity, tax_id: "98-7654321" }])));
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(screen.getByText("Accounts are unavailable.")).toBeTruthy();
    expect(screen.getByText(UNKNOWN_CHANGE)).toBeTruthy();
  });

  it("a remount during a hold releases it by whichever read the screen applied: the mount's own read, applied before the hold's, is enough (section 8, note 4)", async () => {
    const holdsRead = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([{ ...entity, tax_id: null }])))
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockResolvedValueOnce(json({ error: "Accounts are unavailable." }, 503))
      .mockReturnValueOnce(holdsRead.promise)
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, tax_id: "98-7654321" }])),
      );
    const first = render(<PaymentAccountsPage />);
    await saveTaxId("98-7654321");
    await expect(
      screen.findByText("Accounts are unavailable."),
    ).resolves.toBeTruthy();
    first.unmount();

    render(<PaymentAccountsPage />);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(5));
    await screen.findByText("GiveHope Organization");
    await act(async () => {
      holdsRead.answer(json(accounts([{ ...entity, tax_id: null }])));
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(screen.queryByText(UNKNOWN_CHANGE)).toBeNull();
    expect(
      unavailable(screen.getByRole("button", { name: "Save tax ID" })),
    ).toBe(false);
  });
});

describe("The payment accounts screen reads each answer through the route's schema (review of pull request 2993, the same class)", () => {
  it("says an answer of the wrong shape couldn't be read", async () => {
    mocks.fetch.mockResolvedValueOnce(json({ legalEntities: "x" }));
    render(<PaymentAccountsPage />);
    await expect(screen.findByText(UNREAD)).resolves.toBeTruthy();
  });

  it("says the same of an account status this screen does not know, never a blank badge", async () => {
    mocks.fetch.mockResolvedValueOnce(
      json(
        accounts([
          {
            ...entity,
            currentBinding: {
              id: "binding-1",
              version: 1,
              status: "suspended",
              provider_account_ref: "acct_1",
              livemode: false,
              activated_at: null,
              restricted_at: null,
              disconnected_at: null,
              created_at: "2026-12-05T00:00:00.000Z",
              updated_at: "2026-12-05T00:00:00.000Z",
            },
          },
        ]),
      ),
    );
    render(<PaymentAccountsPage />);
    await expect(screen.findByText(UNREAD)).resolves.toBeTruthy();
  });

  it("says onboarding may have started when its answer cannot be read", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json({ onboarding: "elsewhere" }, 201))
      .mockResolvedValueOnce(json(accounts([entity])));
    render(<PaymentAccountsPage />);
    await startOnboarding();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Stripe onboarding may have started",
        {
          description:
            "Stripe onboarding may have started, but its answer couldn’t be read. What is stored is being read again: check it before you try again.",
        },
      ),
    );
    expect(mocks.loadDocument).not.toHaveBeenCalled();
  });

  it("shows a refusal in the route's words only when they are text", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json({ error: { message: "not text" } }, 400));
    render(<PaymentAccountsPage />);
    await startOnboarding();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Unable to start Stripe onboarding",
        {
          description: "Request failed.",
        },
      ),
    );
  });

  it("gives a refusal whose words are blank the screen's own words", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json({ error: "   " }, 400));
    render(<PaymentAccountsPage />);
    await startOnboarding();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Unable to start Stripe onboarding",
        {
          description: "Request failed.",
        },
      ),
    );
  });
});

describe("tax time zone drafts after the authoritative read (AL-2671 FR-01, review thread B)", () => {
  const zoneReceipt = (zone: string) => ({
    result: {
      tenant_id: "00000000-0000-0000-0000-000000000001",
      legal_entity_id: entity.id,
      tax_time_zone: zone,
      changed: true,
    },
    requestId: "request-zone",
  });

  const zoneField = () =>
    screen.getByRole("combobox", { name: "Tax time zone" });

  async function chooseZone(name: string) {
    fireEvent.click(zoneField());

    const search = await screen.findByRole("combobox", {
      name: "Search time zones",
    });

    fireEvent.change(search, { target: { value: name } });
    await screen.findByRole("option", { name });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(zoneField().textContent).toContain(name));
  }

  async function saveZone(name: string) {
    await screen.findByText("GiveHope Organization");
    await chooseZone(name);
    fireEvent.change(screen.getByLabelText("Time zone audit reason"), {
      target: { value: "The ministry files its taxes there" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save time zone" }));
  }

  it("after an unconfirmed save, shows the zone the read that releases it finds stored, never the zone it sent", async () => {
    const read = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockReturnValueOnce(read.promise);
    render(<PaymentAccountsPage />);
    await saveZone("America/Chicago");

    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    expect(toast.error).toHaveBeenCalledWith(
      "Tax time zone may have been saved",
      { description: UNKNOWN_CHANGE },
    );

    read.answer(json(accounts([entity])));

    await waitFor(() =>
      expect(
        unavailable(screen.getByRole("button", { name: "Save time zone" })),
      ).toBe(false),
    );
    expect(zoneField().textContent).toContain("Not set");
    expect(zoneField().textContent).not.toContain("America/Chicago");
  });

  it("keeps a zone chosen while an unconfirmed save is read again, once that read releases the save", async () => {
    const read = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockReturnValueOnce(read.promise);
    render(<PaymentAccountsPage />);
    await saveZone("America/Chicago");
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    await chooseZone("America/Denver");

    read.answer(json(accounts([entity])));

    await waitFor(() =>
      expect(
        unavailable(screen.getByRole("button", { name: "Save time zone" })),
      ).toBe(false),
    );
    expect(zoneField().textContent).toContain("America/Denver");
  });

  it("keeps the zone save locked across Refresh until the write finishes", async () => {
    const write = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockReturnValueOnce(write.promise)
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, legal_name: "Refreshed Organization" }])),
      )
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, tax_time_zone: "America/Chicago" }])),
      );
    render(<PaymentAccountsPage />);
    await saveZone("America/Chicago");
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText("Refreshed Organization");

    const save = () => screen.getByRole("button", { name: "Save time zone" });
    expect(unavailable(save())).toBe(true);
    write.answer(json(zoneReceipt("America/Chicago")));

    await waitFor(() =>
      expect(zoneField().textContent).toContain("America/Chicago"),
    );
    expect(unavailable(save())).toBe(false);
  });

  it.each(["confirmed", "unconfirmed"])(
    "keeps a newer choice of the same zone during readback of a save (%s)",
    async (outcome) => {
      const read = heldRead();
      mocks.fetch
        .mockResolvedValueOnce(json(accounts([entity])))
        .mockResolvedValueOnce(
          outcome === "confirmed"
            ? json(zoneReceipt("America/Chicago"))
            : cutOff('{"result":'),
        )
        .mockReturnValueOnce(read.promise);
      render(<PaymentAccountsPage />);
      await saveZone("America/Chicago");
      await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
      await chooseZone("America/Denver");
      await chooseZone("America/Chicago");

      read.answer(
        json(
          accounts([
            {
              ...entity,
              legal_name: "Updated Organization",
              tax_time_zone: "America/New_York",
            },
          ]),
        ),
      );

      await screen.findByText("Updated Organization");
      expect(zoneField().textContent).toContain("America/Chicago");
    },
  );

  it("after the route's receipt, shows the zone the read after it finds stored", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json(zoneReceipt("America/Chicago")))
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, tax_time_zone: "America/New_York" }])),
      );
    render(<PaymentAccountsPage />);
    await saveZone("America/Chicago");

    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(zoneField().textContent).toContain("America/New_York"),
    );
  });

  it("Refresh shows the stored zone in place of a zone chosen and not saved", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json(accounts([entity])));
    render(<PaymentAccountsPage />);
    await screen.findByText("GiveHope Organization");
    await chooseZone("America/Chicago");

    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));

    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(zoneField().textContent).toContain("Not set"));
  });

  it("after a saved zone, a later Refresh shows what is stored then, not the zone this screen sent", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json(zoneReceipt("America/Chicago")))
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, tax_time_zone: "America/Chicago" }])),
      )
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, tax_time_zone: "America/New_York" }])),
      );
    render(<PaymentAccountsPage />);
    await saveZone("America/Chicago");
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Tax time zone saved",
        expect.anything(),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));

    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(4));
    await waitFor(() =>
      expect(zoneField().textContent).toContain("America/New_York"),
    );
  });

  const chicago = { ...entity, tax_time_zone: "America/Chicago" };

  it("with Chicago stored, after a Los Angeles save that did not commit, shows the Chicago the reread finds, never Los Angeles", async () => {
    const read = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([chicago])))
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockReturnValueOnce(read.promise);
    render(<PaymentAccountsPage />);
    await saveZone("America/Los_Angeles");
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));

    read.answer(json(accounts([chicago])));

    await waitFor(() =>
      expect(
        unavailable(screen.getByRole("button", { name: "Save time zone" })),
      ).toBe(false),
    );
    expect(zoneField().textContent).toContain("America/Chicago");
    expect(zoneField().textContent).not.toContain("America/Los_Angeles");
  });

  it("with Chicago stored, keeps a zone chosen while the reread of a Los Angeles save that did not commit is pending", async () => {
    const read = heldRead();
    mocks.fetch
      .mockResolvedValueOnce(json(accounts([chicago])))
      .mockResolvedValueOnce(cutOff('{"result":'))
      .mockReturnValueOnce(read.promise);
    render(<PaymentAccountsPage />);
    await saveZone("America/Los_Angeles");
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    await chooseZone("America/Denver");

    read.answer(json(accounts([chicago])));

    await waitFor(() =>
      expect(
        unavailable(screen.getByRole("button", { name: "Save time zone" })),
      ).toBe(false),
    );
    expect(zoneField().textContent).toContain("America/Denver");
  });
});

describe("tax time zone choices beyond the runtime's own list (AL-2671 FR-01)", () => {
  const zoneField = () =>
    screen.getByRole("combobox", { name: "Tax time zone" });

  async function chooseZone(name: string) {
    fireEvent.click(zoneField());

    const search = await screen.findByRole("combobox", {
      name: "Search time zones",
    });

    fireEvent.change(search, { target: { value: name } });
    await screen.findByRole("option", { name });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(zoneField().textContent).toContain(name));
  }

  it("shows a stored zone the runtime does not list, and keeps it selectable after another zone is chosen", async () => {
    expect(Intl.supportedValuesOf("timeZone")).not.toContain("Etc/UTC");
    mocks.fetch.mockResolvedValueOnce(
      json(accounts([{ ...entity, tax_time_zone: "Etc/UTC" }])),
    );
    render(<PaymentAccountsPage />);
    await screen.findByText("GiveHope Organization");
    expect(zoneField().textContent).toContain("Etc/UTC");

    await chooseZone("America/Denver");
    await chooseZone("Etc/UTC");
  });

  it("offers the current name of a zone the runtime lists by an older one, the name the database accepts, and not the older one", async () => {
    mocks.fetch.mockResolvedValueOnce(json(accounts([entity])));
    render(<PaymentAccountsPage />);
    await screen.findByText("GiveHope Organization");

    await chooseZone("Asia/Kolkata");
    fireEvent.click(zoneField());

    const search = await screen.findByRole("combobox", {
      name: "Search time zones",
    });

    fireEvent.change(search, { target: { value: "Asia/Calcutta" } });
    await waitFor(() =>
      expect(
        screen.queryByRole("option", { name: "Asia/Calcutta" }),
      ).toBeNull(),
    );
  });

  it("offers UTC, which the database accepts though the runtime does not list it, and saves it", async () => {
    expect(Intl.supportedValuesOf("timeZone")).not.toContain("UTC");
    mocks.fetch
      .mockResolvedValueOnce(
        json(accounts([{ ...entity, tax_time_zone: "America/Chicago" }])),
      )
      .mockResolvedValueOnce(json({ error: "Not now" }, 400));
    render(<PaymentAccountsPage />);
    await screen.findByText("GiveHope Organization");

    await chooseZone("UTC");
    fireEvent.change(screen.getByLabelText("Time zone audit reason"), {
      target: { value: "The ministry files its taxes in UTC" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save time zone" }));

    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
    expect(mocks.fetch.mock.calls[1]).toEqual([
      "/api/admin/payment-accounts/tax-time-zone",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          legalEntityId: entity.id,
          timeZone: "UTC",
          reason: "The ministry files its taxes in UTC",
        }),
      }),
    ]);
  });
});
