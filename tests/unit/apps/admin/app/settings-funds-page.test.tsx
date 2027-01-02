// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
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

import FundsPage from "../../../../../apps/admin/app/(app)/settings/funds/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const h = {
  capabilities: ["contributions.manage_settings"],
  defaults: {
    tenant_default: null as string | null,
    legal_entities: [
      {
        id: "eeeeeeee-0000-4000-8000-00000000000a",
        name: "Example Mission Inc.",
        currency: "usd",
        deductibility_policy: "fully_deductible" as string | null,
      },
    ],
  },
  fetch: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  listStatus: 200,
};

const GENERAL = "aaaaaaaa-0000-4000-8000-00000000000a";
const BUILDING = "aaaaaaaa-0000-4000-8000-00000000000b";
const STARTER = "aaaaaaaa-0000-4000-8000-00000000000c";
const OLD = "aaaaaaaa-0000-4000-8000-00000000000d";

const ON_NEW_RECEIPTS =
  "New receipts use these answers for the tax-deductible amount and say what the donor received. A receipt already issued doesn’t change.";

function fund(
  id: string,
  name: string,
  overrides: {
    legal_entity_id?: string;
    public_visibility?: "listed" | "direct_link_only";
    public_note?: string;
    shortcut_rank?: number;
    restriction_class?: "purpose_restricted" | null;
    is_active?: boolean;
    fund_kind?: "missionary" | "project" | "campaign" | "other";
    fund_code?: string;
    deductibility_policy?: string;
    goods_services_fmv?: number;
    quid_pro_quo?: string;
    fund_code_fixed?: boolean;
  },
) {
  return {
    id,
    tenant_id: "11111111-1111-4111-8111-111111111111",
    legal_entity_id: null,
    name,
    currency: "usd",
    fund_kind: "organization",
    public_visibility: "hidden",
    restriction_class: "unrestricted",
    public_note: null,
    is_active: true,
    shortcut_rank: null,
    deductibility_policy: null,
    goods_services_fmv: null,
    quid_pro_quo: null,
    in_kind_description: null,
    fund_code: `fund-${id.replaceAll("-", "")}`,
    fund_code_fixed: false,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

let funds: ReturnType<typeof fund>[] = [];

function defaultFunds() {
  return [
    fund(GENERAL, "General Fund", {
      public_visibility: "listed",
      public_note: "Where the need is greatest",
      shortcut_rank: 1,
      fund_code_fixed: true,
    }),
    fund(BUILDING, "Building Fund", {
      public_visibility: "direct_link_only",
      restriction_class: "purpose_restricted",
      shortcut_rank: 2,
    }),
    fund(STARTER, "Organization fund", {}),
    fund(OLD, "Old Appeal", { is_active: false }),
  ];
}

function writes(method: string, path?: string) {
  return h.fetch.mock.calls.filter(
    ([url, init]) =>
      init?.method === method && (path === undefined || url === path),
  );
}

function bodyOf(call: Parameters<typeof h.fetch> | undefined) {
  const body = call?.[1]?.body;
  const payload: unknown = JSON.parse(z.string().parse(body));
  assert(payload instanceof Object && !Array.isArray(payload));

  return payload;
}

let client: QueryClient;

beforeEach(() => {
  h.capabilities = ["contributions.manage_settings"];
  h.listStatus = 200;
  funds = defaultFunds();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  h.fetch
    .mockReset()
    .mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";

      if (method === "GET" && url === "/api/admin/organization-funds") {
        return h.listStatus === 200
          ? Response.json({ funds })
          : Response.json({ error: "Forbidden" }, { status: h.listStatus });
      }

      if (url === "/api/admin/organization-funds/deductibility-defaults") {
        return Response.json(
          method === "GET" ? h.defaults : { deductibility_policy: null },
        );
      }

      if (url.endsWith("/deductibility")) {
        return Response.json({ answer: null });
      }

      return Response.json(
        { fund: funds[0] },
        { status: method === "POST" ? 201 : 200 },
      );
    });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show() {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === "/api/auth/session"
      ? Promise.resolve(Response.json({ user }))
      : h.fetch(url, init),
  );

  const initialState = createMCBootstrapState({
    userId: user.id,
    tenantId: "11111111-1111-4111-8111-111111111111",
    email: user.email,
    role: "admin",
    capabilities: h.capabilities,
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider initialState={initialState}>
        <FundsPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

async function loaded() {
  const view = show();
  await view.findByRole("list", { name: "All funds" });

  return view;
}

function itemOf(view: ReturnType<typeof show>, name: string) {
  const list = view.getByRole("list", { name: "All funds" });

  const match = within(list)
    .getAllByRole("listitem")
    .find(
      (item) =>
        item.textContent?.startsWith(name) ||
        item.textContent?.includes(`Code: ${name}`),
    );

  assert.isDefined(match);

  return match;
}

function expectWebStudioWarning(dialog: HTMLElement) {
  expect(dialog.textContent).toContain(
    "Published pages stay public, but visitors can no longer give to this fund from them.",
  );
  expect(dialog.textContent).toContain(
    "Web Studio can’t publish a page or menu that still links to a closed or hidden fund, or to that fund’s page.",
  );
}

describe("AL-2681 WP8d PR 2: /settings/funds, for the organization's administrator", () => {
  it("shows the no-access note and asks nothing without contributions.manage_settings", async () => {
    h.capabilities = ["admin.reports.view", "admin.gifts.manage"];
    const view = show();
    expect(view.getByRole("heading", { level: 1, name: "Funds" })).toBeTruthy();
    expect(view.getByText("No access to Funds")).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("shows the no-access note when the server refuses with 403", async () => {
    h.listStatus = 403;
    const view = show();
    await expect(view.findByText("No access to Funds")).resolves.toBeTruthy();
  });

  it("lists every organization fund, the hidden starter and the closed one included, with its class and visibility", async () => {
    const view = await loaded();
    expect(itemOf(view, "General Fund").textContent).toContain(
      "Listed publicly",
    );
    expect(itemOf(view, "General Fund").textContent).toContain(
      "Where the need is greatest",
    );
    expect(itemOf(view, "Building Fund").textContent).toContain(
      "Purpose-restricted",
    );
    expect(itemOf(view, "Building Fund").textContent).toContain(
      "Direct link only",
    );
    expect(itemOf(view, "Organization fund").textContent).toContain("Hidden");
    expect(itemOf(view, "Old Appeal").textContent).toContain("Closed");
    expect(
      within(itemOf(view, "Old Appeal")).queryByRole("button", {
        name: /^Pin /,
      }),
    ).toBeNull();

    const pinned = view.getByRole("list", { name: "Pinned funds" });
    expect(
      within(pinned)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining("General Fund"),
      expect.stringContaining("Building Fund"),
    ]);
  });

  it("FR-75 (e): makes each fund one item of the list, with no list item outside a list", async () => {
    const view = await loaded();
    const list = view.getByRole("list", { name: "All funds" });
    const items = within(list).getAllByRole("listitem");

    expect(items).toHaveLength(funds.length);
    expect(items.map((item) => item.parentElement)).toEqual(
      funds.map(() => list),
    );
    expect(items.map((item) => item.tagName)).toEqual(funds.map(() => "LI"));
  });

  it("pins, reorders and unpins with the whole order each time", async () => {
    const view = await loaded();
    const path = "/api/admin/organization-funds/shortcuts";

    fireEvent.click(
      view.getByRole("button", { name: "Pin Organization fund" }),
    );
    await waitFor(() => expect(writes("PUT", path)).toHaveLength(1));
    expect(bodyOf(writes("PUT", path)[0])).toEqual({
      fundIds: [GENERAL, BUILDING, STARTER],
    });

    fireEvent.click(
      view.getByRole("button", { name: "Move Building Fund up" }),
    );
    await waitFor(() => expect(writes("PUT", path)).toHaveLength(2));
    expect(bodyOf(writes("PUT", path)[1])).toEqual({
      fundIds: [BUILDING, GENERAL],
    });

    fireEvent.click(view.getByRole("button", { name: "Unpin General Fund" }));
    await waitFor(() => expect(writes("PUT", path)).toHaveLength(3));
    expect(bodyOf(writes("PUT", path)[2])).toEqual({ fundIds: [BUILDING] });
  });

  it("offers no seventh pin", async () => {
    funds = [
      ...Array.from({ length: 6 }, (_, index) =>
        fund(
          `bbbbbbbb-0000-4000-8000-00000000000${index}`,
          `Pinned ${index + 1}`,
          { shortcut_rank: index + 1 },
        ),
      ),
      fund(STARTER, "Organization fund", {}),
    ];
    const view = await loaded();
    const pin = view.getByRole("button", { name: "Pin Organization fund" });
    expect(pin.hasAttribute("disabled")).toBe(true);
    expect(view.getByText(/Six funds are pinned/)).toBeTruthy();
  });

  it("needs a reason to hide a listed fund, and warns about Web Studio", async () => {
    const view = await loaded();

    const change = view.getByRole("button", {
      name: "Change visibility of General Fund",
    });

    expect(change.textContent).toBe("Change visibility");
    fireEvent.click(change);

    const dialog = await view.findByRole("dialog", {
      description: /hidden fund stays open for staff/i,
    });

    const visibility = within(dialog).getByRole("group", {
      name: "Donor visibility",
    });

    fireEvent.click(within(visibility).getByRole("radio", { name: "Hidden" }));
    expectWebStudioWarning(dialog);

    const save = within(dialog).getByRole("button", {
      name: "Save visibility",
    });

    fireEvent.click(save);
    expect(writes("POST")).toHaveLength(0);
    expect(within(dialog).getByText(/Give a reason/)).toBeTruthy();

    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Campaign ended" },
    });
    fireEvent.click(save);
    const path = `/api/admin/organization-funds/${GENERAL}/visibility`;
    await waitFor(() => expect(writes("POST", path)).toHaveLength(1));
    expect(bodyOf(writes("POST", path)[0])).toEqual({
      publicVisibility: "hidden",
      reason: "Campaign ended",
    });
  });

  const entity = "bbbbbbbb-0000-4000-8000-00000000000a";
  const loan = "cccccccc-0000-4000-8000-00000000000a";

  async function closingFund(check: () => Promise<Response>) {
    const usual = h.fetch.getMockImplementation();
    funds = [fund(BUILDING, "Building Fund", { legal_entity_id: entity })];
    h.fetch.mockImplementation(async (url, init) => {
      if (
        url === `/api/admin/accounting/fund-transfers?legalEntityId=${entity}`
      ) {
        return await check();
      }

      if (!usual) {
        throw new Error("Expected the funds route");
      }

      return await usual(url, init);
    });
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "Close Building Fund" }));
    await act(async () => {
      await vi.dynamicImportSettled();
    });

    return within(await view.findByRole("alertdialog"));
  }

  async function finishClosing(
    dialog: Awaited<ReturnType<typeof closingFund>>,
  ) {
    fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), {
      target: { value: "Building complete" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Close fund" }));
    await waitFor(() =>
      expect(
        writes("POST", `/api/admin/organization-funds/${BUILDING}/close`),
      ).toHaveLength(1),
    );
  }

  const outstanding = () =>
    Promise.resolve(
      Response.json({
        state: "found",
        legalEntityId: entity,
        openingEntryId: null,
        unpaired: [],
        suggestions: [],
        loans: [
          {
            loanId: loan,
            lenderId: GENERAL,
            lender: "General",
            borrowerId: BUILDING,
            borrower: "Building Fund",
            dueOn: null,
            late: false,
            lentCents: 50_000,
            paidCents: 16_667,
            openCents: 33_333,
            entryIds: [STARTER],
            fromOpening: false,
          },
        ],
      }),
    );

  it("links to the open loan at closing and still lets the borrower close", async () => {
    h.capabilities.push("accounting.view");
    const dialog = await closingFund(outstanding);

    const link = await dialog.findByRole("link", {
      name: /loan from General/u,
    });

    expect(link.getAttribute("href")).toContain(`/accounting#loan-${loan}`);
    expect(link.closest("li")?.textContent).toContain("$333.33");
    await finishClosing(dialog);
  });

  it("neither requests nor mentions loans without permission to read Accounting", async () => {
    const check = vi.fn(outstanding);
    const dialog = await closingFund(check);
    expect(dialog.queryByText(/loan/iu)).toBeNull();
    expect(dialog.queryByRole("button", { name: "Try again" })).toBeNull();
    await finishClosing(dialog);
    expect(check).not.toHaveBeenCalled();
  });

  it("keeps closing available while the loan check is outstanding", async () => {
    h.capabilities.push("accounting.view");
    const pending = Promise.withResolvers<Response>();
    const check = vi.fn(() => pending.promise);
    const dialog = await closingFund(check);
    await waitFor(() => expect(check).toHaveBeenCalledOnce());
    await finishClosing(dialog);
    pending.resolve(await outstanding());
  });

  it("still closes if the optional loan note throws", async () => {
    h.capabilities.push("accounting.view");
    let tried = false;

    client.setQueryData(["admin", "accounting", "entries", "loans", entity], {
      legalEntityId: entity,
      get loans() {
        tried = true;

        throw new Error("Unreadable loan balance");
      },
    });

    const report = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      const dialog = await closingFund(outstanding);
      await waitFor(() => expect(tried).toBe(true));
      expect(
        dialog.queryByRole("link", { name: /loan from General/u }),
      ).toBeNull();
      await finishClosing(dialog);
    } finally {
      report.mockRestore();
    }
  });

  it("lets a person retry the loan check without losing the closing reason", async () => {
    h.capabilities.push("accounting.view");

    const check = vi
      .fn(outstanding)
      .mockResolvedValueOnce(new Response(null, { status: 503 }));

    const dialog = await closingFund(check);
    await dialog.findByText("We couldn't check for open loans.");
    fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), {
      target: { value: "Building complete" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
    await dialog.findByRole("link", { name: /loan from General/u });
    expect(dialog.getByDisplayValue("Building complete")).toBeTruthy();
    expect(check).toHaveBeenCalledTimes(2);
    expect(dialog.queryByText("We couldn't check for open loans.")).toBeNull();
  });

  it("explains closure before taking a reason and lets staff cancel without closing", async () => {
    const view = await loaded();
    const trigger = view.getByRole("button", { name: "Close Building Fund" });
    expect(trigger.getAttribute("data-variant")).toBe("ghost");
    expect(view.queryByRole("button", { name: "Close Old Appeal" })).toBeNull();
    fireEvent.click(trigger);

    const dialog = await view.findByRole("alertdialog", {
      name: "Close Building Fund?",
      description:
        /^Closing can’t be undone\. You can’t reopen this fund, and no new gift can name it\. Its code is fund-[0-9a-f]{32}\.$/,
    });

    const effects = within(dialog).getAllByRole("listitem");
    expect(effects.map((item) => item.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /in progress.*Past gifts stay in Reports.*receipts and corrections keep working/,
        ),
        expect.stringMatching(/shortcut.*Home, Reports and search/),
        expect.stringMatching(
          /can’t close a fund yet.*active monthly gift.*money still to collect.*nobody has allocated yet/,
        ),
        expect.stringMatching(/Web Studio/),
      ]),
    );
    expectWebStudioWarning(dialog);
    expect(writes("POST")).toHaveLength(0);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Building finished" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(writes("POST")).toHaveLength(0);
  });

  it.each([
    ["project", "Project fund"],
    ["campaign", "Campaign"],
    ["other", "Other fund"],
  ] as const)(
    "AL-696: lists a %s fund with its kind, and offers only what donors receive and closing",
    async (kind, label) => {
      funds = [
        fund(STARTER, "Clean Water", {
          fund_kind: kind,
          public_visibility: "direct_link_only",
          restriction_class: null,
          fund_code: "clean-water",
        }),
        fund(OLD, "Dry Wells", { fund_kind: kind, restriction_class: null }),
      ];
      const view = await loaded();
      const item = itemOf(view, "Clean Water");

      expect(item.textContent).toContain(
        `${label} · Restriction: Not recorded · Open`,
      );
      expect(itemOf(view, "Dry Wells").textContent).toContain(
        `${label} · Restriction: Not recorded · Hidden`,
      );
      expect(item.textContent).toContain(
        "Nobody has said what donors receive.",
      );
      expect(
        within(item)
          .getAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual(["What donors receive", "Close"]);

      fireEvent.click(
        within(item).getByRole("button", { name: "Close Clean Water" }),
      );

      const dialog = await view.findByRole("alertdialog", {
        name: "Close Clean Water?",
      });

      expect(dialog.textContent).toContain("Its code is clean-water.");
      expect(dialog.textContent).not.toMatch(/shortcut|worker/i);
      expectWebStudioWarning(dialog);
    },
  );

  it("AL-696: shows a closed fund of another kind as closed, with no way to close it again", async () => {
    funds = [
      fund(OLD, "Old Wells", {
        fund_kind: "project",
        restriction_class: null,
        is_active: false,
      }),
    ];
    const view = await loaded();
    const item = itemOf(view, "Old Wells");

    expect(item.textContent).toContain(
      "Project fund · Restriction: Not recorded · Closed",
    );
    expect(
      within(item)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["What donors receive"]);
  });

  it("AL-696: tells one worker's two funds apart by code, says the worker's own page goes on, and shows why closing was refused", async () => {
    const REFUSAL =
      "This fund still has an active monthly gift, so it cannot be closed yet.";

    funds = [
      fund(STARTER, "Worker 12", {
        fund_kind: "missionary",
        public_visibility: "direct_link_only",
        restriction_class: null,
        fund_code: "field-one",
      }),
      fund(OLD, "Worker 12", {
        fund_kind: "missionary",
        public_visibility: "direct_link_only",
        restriction_class: null,
        fund_code: "field-two",
      }),
    ];
    const view = await loaded();

    expect(itemOf(view, "field-one").textContent).toContain(
      "Missionary fund · Restriction: Not recorded · Open",
    );
    expect(
      view.getByRole("button", {
        name: "What donors receive: Worker 12 (field-one)",
      }),
    ).toBeTruthy();
    fireEvent.click(
      view.getByRole("button", { name: "Close Worker 12 (field-two)" }),
    );

    const dialog = await view.findByRole("alertdialog", {
      name: "Close Worker 12 (field-two)?",
    });

    expect(dialog.textContent).not.toContain("Its code is");
    expect(dialog.textContent).toContain(
      "Gifts made on the page of Worker 12 name the worker and not this fund, so they go on.",
    );

    h.fetch.mockResolvedValueOnce(
      Response.json({ error: REFUSAL }, { status: 409 }),
    );
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Moved home" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close fund" }));
    await expect(within(dialog).findByText(REFUSAL)).resolves.toBeTruthy();
    expect(
      writes("POST", `/api/admin/organization-funds/${OLD}/close`),
    ).toHaveLength(1);
  });

  it("needs a reason of at least three characters to close a fund", async () => {
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "Close Building Fund" }));
    const dialog = await view.findByRole("alertdialog");
    const close = within(dialog).getByRole("button", { name: "Close fund" });
    expect(close.getAttribute("data-variant")).toBe("destructive");
    fireEvent.click(close);
    expect(writes("POST")).toHaveLength(0);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: " xy " },
    });
    fireEvent.click(close);
    expect(within(dialog).getByText(/Give a reason/)).toBeTruthy();
    expect(writes("POST")).toHaveLength(0);

    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Building finished" },
    });
    fireEvent.click(close);
    const path = `/api/admin/organization-funds/${BUILDING}/close`;
    await waitFor(() => expect(writes("POST", path)).toHaveLength(1));
    expect(bodyOf(writes("POST", path)[0])).toEqual({
      reason: "Building finished",
    });
  });

  it("opens a fund for staff but defaults to hidden from donors", async () => {
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "New fund" }));

    const dialog = await view.findByRole("dialog", {
      name: "New fund",
      description: /open.*staff.*hidden from donors by default/i,
    });

    const visibility = within(dialog).getByRole("group", {
      name: "Donor visibility",
    });

    expect(
      within(visibility).getByRole("radio", {
        name: "Hidden",
        checked: true,
        description: /can’t start new gifts, even with a direct link/i,
      }),
    ).toBeTruthy();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Relief Fund" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create fund" }),
    );
    const path = "/api/admin/organization-funds";
    await waitFor(() => expect(writes("POST", path)).toHaveLength(1));
    expect(bodyOf(writes("POST", path)[0])).toEqual({
      name: "Relief Fund",
      restrictionClass: "unrestricted",
      publicVisibility: "hidden",
      publicNote: null,
    });
  });

  it("creates a fund with its class, visibility and public note", async () => {
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "New fund" }));
    const dialog = await view.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Mercy Fund" },
    });
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Purpose-restricted" }),
    );
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Listed publicly" }),
    );
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Public note" }),
      { target: { value: "Help in hard times" } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create fund" }),
    );

    const path = "/api/admin/organization-funds";
    await waitFor(() => expect(writes("POST", path)).toHaveLength(1));
    expect(bodyOf(writes("POST", path)[0])).toEqual({
      name: "Mercy Fund",
      restrictionClass: "purpose_restricted",
      publicVisibility: "listed",
      publicNote: "Help in hard times",
    });
  });

  it("AL-2671: keeps the typed fund and says why its name was refused", async () => {
    const refusal =
      "This fund name cannot be used. Choose one without a person's name.";

    const usual = h.fetch.getMockImplementation();
    h.fetch.mockImplementation(async (url, init) => {
      if (init?.method === "POST") {
        return Response.json({ error: refusal }, { status: 409 });
      }

      assert.isDefined(usual);

      return await usual(url, init);
    });

    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "New fund" }));
    const dialog = await view.findByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    assert.instanceOf(name, HTMLInputElement);
    fireEvent.change(name, { target: { value: "Rowan Realname wells" } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create fund" }),
    );

    await expect(within(dialog).findByText(refusal)).resolves.toBeTruthy();
    expect(name.value).toBe("Rowan Realname wells");
  });

  it("tells staff choosing Listed publicly that the home page checks only the first 12 listed funds by name, and shows those checkout takes", async () => {
    const hint =
      "Can appear on your website’s home page. It checks only the first 12 listed funds by name and shows the ones that can take gifts now. Donors can also give with a direct link.";

    const view = await loaded();

    fireEvent.click(view.getByRole("button", { name: "New fund" }));
    const created = await view.findByRole("dialog");
    expect(
      within(created).getByRole("radio", {
        name: "Listed publicly",
        description: hint,
      }),
    ).toBeTruthy();
    expect(created.textContent).not.toContain(
      "Offered on your public giving pages.",
    );
    fireEvent.click(within(created).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());

    fireEvent.click(
      view.getByRole("button", { name: "Change visibility of Building Fund" }),
    );
    const changed = await view.findByRole("dialog");
    expect(
      within(changed).getByRole("radio", {
        name: "Listed publicly",
        description: hint,
      }),
    ).toBeTruthy();
  });

  it("edits a fund's name, class and public note", async () => {
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "Edit General Fund" }));
    const dialog = await view.findByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    assert.instanceOf(name, HTMLInputElement);
    expect(name.value).toBe("General Fund");
    fireEvent.change(name, { target: { value: "General Ministry Fund" } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    const path = `/api/admin/organization-funds/${GENERAL}`;
    await waitFor(() => expect(writes("PATCH", path)).toHaveLength(1));
    expect(bodyOf(writes("PATCH", path)[0])).toEqual({
      name: "General Ministry Fund",
      restrictionClass: "unrestricted",
      publicNote: "Where the need is greatest",
    });
  });

  const BUILDING_CODE = "fund-aaaaaaaa00004000800000000000000b";
  const BUILDING_PATH = `/api/admin/organization-funds/${BUILDING}`;

  async function editing(name: string) {
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: `Edit ${name}` }));
    const dialog = await view.findByRole("dialog");
    const code = within(dialog).getByRole("textbox", { name: "Code" });
    assert.instanceOf(code, HTMLInputElement);

    const save = () =>
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save changes" }),
      );

    return { view, dialog, code, save };
  }

  it("AL-696: shows each fund's code and says which can no longer change", async () => {
    const view = await loaded();
    expect(itemOf(view, "Building Fund").textContent).toContain(
      `Code: ${BUILDING_CODE}`,
    );
    expect(itemOf(view, "Building Fund").textContent).not.toContain(
      "can no longer change",
    );
    expect(itemOf(view, "General Fund").textContent).toContain(
      "Code: fund-aaaaaaaa00004000800000000000000a (can no longer change)",
    );
  });

  it("AL-696: changes a code alone, and changes it before the other fields", async () => {
    const { code, dialog, save } = await editing("Building Fund");
    expect(code.value).toBe(BUILDING_CODE);
    expect(code.readOnly).toBe(false);
    fireEvent.change(code, { target: { value: " building " } });
    save();
    await waitFor(() => expect(writes("PATCH", BUILDING_PATH)).toHaveLength(1));
    expect(bodyOf(writes("PATCH", BUILDING_PATH)[0])).toEqual({
      fundCode: "building",
    });
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    cleanup();
    h.fetch.mockClear();

    const both = await editing("Building Fund");
    fireEvent.change(both.code, { target: { value: "building" } });
    fireEvent.change(
      within(both.dialog).getByRole("textbox", { name: "Name" }),
      { target: { value: "New Building" } },
    );
    both.save();
    await waitFor(() => expect(writes("PATCH", BUILDING_PATH)).toHaveLength(2));
    expect(writes("PATCH", BUILDING_PATH).map(bodyOf)).toEqual([
      { fundCode: "building" },
      {
        name: "New Building",
        restrictionClass: "purpose_restricted",
        publicNote: null,
      },
    ]);
  });

  it("AL-696: explains a code with a wrong character at the field and sends nothing", async () => {
    const { code, dialog, save } = await editing("Building Fund");
    fireEvent.change(code, { target: { value: "-Building" } });
    save();
    await within(dialog).findByText(
      "Use 1 to 64 lowercase letters, numbers, dots, underscores, colons or hyphens. Start with a letter or number.",
    );
    expect(code.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(code);
    expect(writes("PATCH")).toHaveLength(0);
  });

  it("AL-696: shows a fixed code that cannot be edited and says why", async () => {
    const { dialog } = await editing("General Fund");

    const code = within(dialog).getByRole("textbox", {
      name: "Code",
      description:
        "A gift or monthly sign-up already names this fund, so its code can no longer change.",
    });

    assert.instanceOf(code, HTMLInputElement);
    expect(code.readOnly).toBe(true);
  });

  it("AL-696: keeps the dialog open with the server's reason, and says when only the code was saved", async () => {
    const taken = "This code is not available. Choose another one.";
    const locked = "This fund has received a gift.";

    const answers = [
      Response.json({ error: taken }, { status: 409 }),
      Response.json({ fund: {} }),
      Response.json({ error: locked }, { status: 409 }),
    ];

    const usual = h.fetch.getMockImplementation();
    h.fetch.mockImplementation(async (url, init) => {
      const answer = init?.method === "PATCH" ? answers.shift() : undefined;

      if (answer) {
        return answer;
      }

      assert.isDefined(usual);

      return await usual(url, init);
    });

    const { code, dialog, save } = await editing("Building Fund");
    fireEvent.change(code, { target: { value: "building" } });
    save();
    await within(dialog).findByText(taken);

    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "New Building" },
    });
    await waitFor(() =>
      expect(
        within(dialog)
          .getByRole("button", { name: "Save changes" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    save();
    await within(dialog).findByText(`The code was saved. ${locked}`);
  });

  function serveBuilding(refusals: string[]) {
    const usual = h.fetch.getMockImplementation();
    h.fetch.mockImplementation(async (url, init) => {
      if (init?.method === "PATCH" && url === BUILDING_PATH) {
        const { fundCode } = z
          .object({ fundCode: z.string().optional() })
          .parse(JSON.parse(z.string().parse(init.body)));

        if (fundCode !== undefined) {
          funds = funds.map((row) =>
            row.id === BUILDING ? { ...row, fund_code: fundCode } : row,
          );

          return Response.json({ fund: {} });
        }

        const error = refusals.shift();

        if (error) {
          return Response.json({ error }, { status: 409 });
        }
      }

      assert.isDefined(usual);

      return await usual(url, init);
    });
  }

  const saveIsReady = (dialog: HTMLElement) =>
    waitFor(() =>
      expect(
        within(dialog)
          .getByRole("button", { name: "Save changes" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );

  it("AL-696: puts the old code back after the code was saved and the name was refused", async () => {
    serveBuilding(["This name is taken."]);
    const { code, dialog, save } = await editing("Building Fund");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    assert.instanceOf(name, HTMLInputElement);
    fireEvent.change(code, { target: { value: "building" } });
    fireEvent.change(name, { target: { value: "New Building" } });
    save();
    await within(dialog).findByText("The code was saved. This name is taken.");
    await saveIsReady(dialog);
    expect(name.value).toBe("New Building");

    fireEvent.change(code, { target: { value: BUILDING_CODE } });
    save();
    await waitFor(() => expect(dialog.isConnected).toBe(false));

    const edit = {
      name: "New Building",
      restrictionClass: "purpose_restricted",
      publicNote: null,
    };

    expect(writes("PATCH", BUILDING_PATH).map(bodyOf)).toEqual([
      { fundCode: "building" },
      edit,
      { fundCode: BUILDING_CODE },
      edit,
    ]);
  });

  it("AL-696: makes the code read-only in the open dialog when a gift has just fixed it, and keeps the other fields", async () => {
    const { code, dialog, save } = await editing("Building Fund");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    const note = within(dialog).getByRole("textbox", { name: "Public note" });
    assert.instanceOf(name, HTMLInputElement);
    assert.instanceOf(note, HTMLTextAreaElement);
    fireEvent.change(code, { target: { value: "building" } });
    fireEvent.change(name, { target: { value: "New Building" } });

    funds = funds.map((row) =>
      row.id === BUILDING
        ? { ...row, fund_code_fixed: true, public_note: "Saved by a colleague" }
        : row,
    );
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(code.readOnly).toBe(true));
    expect(code.value).toBe(BUILDING_CODE);
    expect(name.value).toBe("New Building");
    expect(note.value).toBe("Saved by a colleague");

    save();
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(writes("PATCH", BUILDING_PATH).map(bodyOf)).toEqual([
      {
        name: "New Building",
        restrictionClass: "purpose_restricted",
        publicNote: "Saved by a colleague",
      },
    ]);
  });

  it("AL-696: asks for a reason to hide a fund that a colleague listed while the dialog was open", async () => {
    const view = await loaded();
    fireEvent.click(
      view.getByRole("button", { name: "Change visibility of Building Fund" }),
    );
    const dialog = await view.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Hidden" }));
    within(dialog).getByText("Optional. It is kept with the change.");

    funds = funds.map((row) =>
      row.id === BUILDING ? { ...row, public_visibility: "listed" } : row,
    );
    await act(() => client.invalidateQueries());
    await within(dialog).findByText(
      "Needed to hide a listed fund. It is kept with the change.",
    );

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save visibility" }),
    );
    await within(dialog).findByText("Give a reason of at least 3 characters.");
    expect([...writes("PATCH"), ...writes("POST")]).toHaveLength(0);
  });

  it("AL-575: shows what donors to each fund receive, and says so when nobody has answered", async () => {
    funds = [
      fund(GENERAL, "General Fund", {}),
      fund(BUILDING, "Banquet", {
        deductibility_policy: "has_goods_services",
        goods_services_fmv: 5000,
        quid_pro_quo: "A dinner",
      }),
    ];
    const view = await loaded();
    expect(itemOf(view, "General Fund").textContent).toContain(
      "Nobody has said what donors receive.",
    );
    expect(itemOf(view, "Banquet").textContent).toContain(
      "Donors receive: A dinner, worth $50.00",
    );
  });

  it("AL-575: sends a fund's answer with its reason and reads the funds again", async () => {
    const view = await loaded();
    fireEvent.click(
      view.getByRole("button", { name: "What donors receive: General Fund" }),
    );
    const dialog = await view.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Nothing in return" }),
    );
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Reviewed the appeal" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save answer" }),
    );
    const path = `/api/admin/organization-funds/${GENERAL}/deductibility`;
    await waitFor(() => expect(writes("POST", path)).toHaveLength(1));
    expect(bodyOf(writes("POST", path)[0])).toEqual({
      answer: { deductibility_policy: "fully_deductible" },
      reason: "Reviewed the appeal",
    });
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(
      h.fetch.mock.calls.filter(
        ([url]) => url === "/api/admin/organization-funds",
      ).length,
    ).toBeGreaterThan(1);
  });

  it("AL-575: keeps a default for each legal entity and for the organization", async () => {
    const view = await loaded();

    const section = within(
      await view.findByRole("region", { name: "When a fund has no answer" }),
    );

    const path = "/api/admin/organization-funds/deductibility-defaults";

    expect(
      (await section.findByText("Example Mission Inc.")).closest("li")
        ?.textContent,
    ).toContain("Nothing in return");
    expect(
      section.getByText("Your organization").closest("li")?.textContent,
    ).toContain("No default");

    fireEvent.click(
      section.getByRole("button", { name: "Change: Your organization" }),
    );
    const dialog = await view.findByRole("dialog");
    expect(
      within(dialog).queryByRole("radio", { name: "Goods or services" }),
    ).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Not deductible" }),
    );
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Board decision" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save answer" }),
    );
    await waitFor(() => expect(writes("PUT", path)).toHaveLength(1));
    expect(bodyOf(writes("PUT", path)[0])).toEqual({
      legalEntityId: null,
      policy: "non_deductible",
      reason: "Board decision",
    });
  });

  it("AL-575: says beside the defaults and in the dialog what new receipts do with the answers", async () => {
    const view = await loaded();

    const section = await view.findByRole("region", {
      name: "When a fund has no answer",
    });

    expect(section.textContent).toContain(ON_NEW_RECEIPTS);
    fireEvent.click(
      view.getByRole("button", { name: "What donors receive: General Fund" }),
    );
    const dialog = await view.findByRole("dialog");
    expect(dialog.textContent).toContain(ON_NEW_RECEIPTS);
    expect(dialog.textContent).not.toContain("Core uses this answer");
  });

  it.each([
    ["New fund", "Unrestricted"],
    ["Edit Building Fund", "Purpose-restricted"],
  ])(
    "explains which fields financial activity locks in %s",
    async (action, selected) => {
      const view = await loaded();
      fireEvent.click(view.getByRole("button", { name: action }));
      const dialog = within(await view.findByRole("dialog"));

      expect(
        dialog.getByRole("radio", {
          name: "Unrestricted",
          checked: selected === "Unrestricted",
          description:
            /general use.*financial activity locks the restriction.*still rename/i,
        }),
      ).toBeTruthy();
      expect(
        dialog.getByRole("radio", {
          name: "Purpose-restricted",
          checked: selected === "Purpose-restricted",
          description:
            /specific purpose.*financial activity locks the restriction and the fund name/i,
        }),
      ).toBeTruthy();
    },
  );
});
