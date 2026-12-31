// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import AccountingPage from "../../../../../apps/admin/app/(app)/accounting/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { ACCOUNTING_AUTHORITIES } from "../../../../../packages/api/src/admin/accounting/answer";
import type { AccountingBooks } from "../../../../../packages/api/src/admin/accounting/answer";
import {
  MAPPING_CHANGED,
  MAPPING_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/mapping-answer";
import type {
  FundMapping,
  MappingMissionary,
} from "../../../../../packages/api/src/admin/accounting/mapping-answer";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";
const GENERAL = "f0000000-0000-4000-8000-000000000001";
const WATER = "f0000000-0000-4000-8000-000000000002";
const ADA = "b0000000-0000-4000-8000-000000000001";
const BEN = "b1000000-0000-4000-8000-000000000002";
const URL = "/api/admin/accounting";
const TITLE = "Funds for your missionaries";
const REVIEW = "Review and use this mapping";

const doorway = {
  state: "found",
  doorway: {
    view: "ready_for_accounting",
    legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
    setup: {
      status: "started",
      revision: 1,
      startedAt: "2026-12-22T10:00:00Z",
    },
    freshness: { observedAt: "2026-12-22T10:05:00Z", basis: "projection" },
    authorities: ACCOUNTING_AUTHORITIES,
    sources: [{ source: "posted_contributions", status: "ready" }],
  },
};

const notManaged: AccountingBooks = {
  legalEntityId: ENTITY,
  state: "not_managed",
  kind: null,
  effectiveFrom: null,
  today: "2026-12-24",
  earlierActivity: [],
  refusal: null,
  canStart: false,
  attestation: { text: "I confirm these answers.", sha256: "a".repeat(64) },
  packageAttestations: {
    none: { text: "These are all its balances.", sha256: "c".repeat(64) },
    exist: { text: "The old books are closed.", sha256: "d".repeat(64) },
  },
  preparations: [],
};

const keptInAsym: AccountingBooks = {
  ...notManaged,
  state: "native",
  kind: "core_ledger",
  effectiveFrom: "2027-01-01",
};

const ada: MappingMissionary = {
  id: ADA,
  name: "Ada Field",
  fundId: null,
  needs: "not_assigned",
  waiting: [{ currency: "usd", gifts: 4, amount: 120_050 }],
};

const ben: MappingMissionary = {
  id: BEN,
  name: "Ben Shore",
  fundId: GENERAL,
  needs: null,
  waiting: [],
};

const first: FundMapping = {
  legalEntityId: ENTITY,
  books: "being_prepared",
  openingDate: "2027-01-01",
  policyConfirmed: true,
  version: 0,
  missionaries: [ada],
  funds: [
    {
      id: GENERAL,
      name: "General Fund",
      restrictionClass: "unrestricted",
      isActive: true,
    },
    {
      id: WATER,
      name: "Water Fund",
      restrictionClass: "purpose_restricted",
      isActive: true,
    },
  ],
  versions: [],
};

const versionOne = {
  version: 1,
  reason: null,
  effectiveFrom: "2026-12-23T10:00:00Z",
  activatedByName: "Cy Finance",
};

const second: FundMapping = {
  ...first,
  version: 1,
  missionaries: [ben, ada],
  versions: [versionOne],
};

const versionTwo = {
  version: 2,
  reason: "Our board agreed.",
  effectiveFrom: "2026-12-24T10:00:00Z",
  activatedByName: "Cy Finance",
};

const adaIn = (fundId: string): MappingMissionary => ({
  ...ada,
  fundId,
  needs: null,
  waiting: [],
});

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (mapping: FundMapping) => json({ state: "found", mapping });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const used = (version: number) =>
  json({
    outcome: "applied",
    legalEntityId: ENTITY,
    version,
    effectiveFrom: "2026-12-24T10:00:00Z",
  });

const refused = (code: string, error: string, status: number) =>
  json({ code, error }, { status, headers: { "x-asym-route-refusal": "1" } });

interface Answers {
  capabilities: string[];
  books: Answer;
  mapping: Answer;
  write: Answer;
}

const usual: Answers = {
  capabilities: ["accounting.view", "accounting.manage_setup"],
  books: json({ state: "found", books: keptInAsym }),
  mapping: found(first),
  write: used(1),
};

const answers = { ...usual };

const sentSchema = z.looseObject({ commandId: z.uuid() });

const sent = vi.fn<(body: z.infer<typeof sentSchema>) => void>();

const asked = vi.fn<(url: string) => void>();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  Object.assign(answers, usual);
  sent.mockReset();
  asked.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked(url);

    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    if (init?.method === "POST") {
      sent(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

      return await answers.write();
    }

    if (url === `${URL}/mapping`) {
      return await answers.mapping();
    }

    if (url === `${URL}/books`) {
      return await answers.books();
    }

    return url === URL
      ? Response.json(doorway)
      : Response.json({ state: "blocked", reason: "setup_not_started" });
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: user.id,
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: user.email,
          role: "finance",
          capabilities: answers.capabilities,
        })}
      >
        <AccountingPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

async function section() {
  const region = await show().findByRole("region", { name: TITLE });

  await waitFor(() => {
    expect(region.getAttribute("aria-busy")).toBe("false");
  });

  return within(region);
}

type Section = Awaited<ReturnType<typeof section>>;

const click = (view: Section, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

async function choose(view: Section, missionary: string, fund: string) {
  await act(async () => {
    fireEvent.click(
      view.getByRole("combobox", { name: `Fund for ${missionary}` }),
    );
  });

  const option = await waitFor(() =>
    within(document.body).getByRole("option", { name: new RegExp(fund, "u") }),
  );

  await act(async () => {
    fireEvent.click(option);
  });
}

const giveReason = (view: Section) =>
  fireEvent.change(view.getByRole("textbox"), {
    target: { value: "Our board agreed." },
  });

const listed = (view: Section) =>
  view.getAllByRole("listitem").map((item) => item.textContent);

const focused = () =>
  waitFor(() => {
    expect(document.activeElement?.textContent).toBe(TITLE);
  });

const reread = () =>
  act(() => client.invalidateQueries({ queryKey: ["admin", "accounting"] }));

async function changing() {
  answers.mapping = found(second);
  const view = await section();
  await choose(view, "Ada Field", "Water Fund");
  click(view, REVIEW);
  giveReason(view);

  return view;
}

const stored = {
  ...second,
  version: 2,
  missionaries: [adaIn(WATER), ben],
  versions: [versionTwo, versionOne],
};

describe("AL-1055: the funds of the missionaries", () => {
  it("says who has no fund, how much waits, and that the books haven't started", async () => {
    const view = await section();
    expect(view.getByText("1 without a fund")).toBeTruthy();
    expect(view.getByText("Needs a fund")).toBeTruthy();
    expect(view.getByText("4 gifts are waiting: $1,200.50")).toBeTruthy();
    expect(view.getByText(/These books haven’t started yet/u).textContent).toBe(
      "These books haven’t started yet. What you choose here waits for them. Your opening balances use these funds too. A gift from before the opening can need one, even if no gifts are waiting here.",
    );
    expect(view.getByText(/waits until you have chosen one/u)).toBeTruthy();
  });

  it("puts missionaries without a fund first, the ones with the most gifts on top", async () => {
    answers.mapping = found({
      ...second,
      missionaries: [
        ben,
        { ...ada, id: BEN.replace("b1", "b2"), name: "Aaron", waiting: [] },
        ada,
      ],
    });
    const rows = listed(await section());
    expect(rows[0]).toContain("Ada Field");
    expect(rows[1]).toContain("Aaron");
    expect(rows[2]).toContain("Ben Shore");
  });

  it("shows each currency by itself and never adds them", async () => {
    answers.mapping = found({
      ...first,
      missionaries: [
        {
          ...ada,
          waiting: [
            { currency: "eur", gifts: 1, amount: 1000 },
            { currency: "usd", gifts: 2, amount: 2000 },
          ],
        },
      ],
    });
    const view = await section();
    expect(
      view.getByText("3 gifts are waiting: €10.00 and $20.00"),
    ).toBeTruthy();
  });

  it("reviews the first mapping without a reason and sends only what was chosen", async () => {
    const view = await section();
    await choose(view, "Ada Field", "Water Fund");
    expect(view.getAllByText("For a specific purpose")).toHaveLength(1);
    click(view, REVIEW);
    await focused();
    expect(view.getByText("Ada Field")).toBeTruthy();
    expect(view.getByText("No fund")).toBeTruthy();
    expect(view.getByText("Water Fund")).toBeTruthy();
    expect(view.getByText(/from the opening of these books/u).textContent).toBe(
      "This counts from the opening of these books on January 1, 2027, and for the opening balances too. You can change it again later.",
    );
    expect(view.getByText(/Every gift to a fund stays/u)).toBeTruthy();
    expect(view.queryByRole("textbox")).toBeNull();
    expect(sent).not.toHaveBeenCalled();
    answers.mapping = found({
      ...first,
      version: 1,
      missionaries: [adaIn(WATER)],
      versions: [versionOne],
    });
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText("Ready")).toBeTruthy();
    });
    expect(sent).toHaveBeenCalledOnce();
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      legalEntityId: ENTITY,
      expectedVersion: 0,
      changes: [{ missionaryId: ADA, fundId: WATER }],
      reason: null,
    });
    await focused();
    expect(view.queryByRole("button", { name: REVIEW })).toBeNull();
  });

  it("lets a first mapping be used while missionaries still need a fund, and says so", async () => {
    const view = await section();
    click(view, REVIEW);
    expect(view.getByText(/haven’t chosen a fund/u)).toBeTruthy();
    expect(view.getByText(/will still need a fund/u).textContent).toBe(
      "1 missionary will still need a fund. Their gifts will wait until you choose one.",
    );
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({ changes: [] });
  });

  it("asks why a later mapping changes before it sends anything", async () => {
    answers.mapping = found({ ...second, books: "started" });
    const view = await section();
    await choose(view, "Ben Shore", "No fund");
    click(view, REVIEW);
    expect(view.getByText(/from the moment you use it/u)).toBeTruthy();
    expect(view.getByText(/2 missionaries will still need/u)).toBeTruthy();
    click(view, "Use this mapping");
    expect(view.getAllByText(MAPPING_REFUSED.reason_missing)).toHaveLength(2);
    expect(sent).not.toHaveBeenCalled();
    giveReason(view);
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      expectedVersion: 1,
      changes: [{ missionaryId: BEN, fundId: null }],
      reason: "Our board agreed.",
    });
  });

  it("says what is wrong with a reason that is too long", async () => {
    const view = await changing();
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "a".repeat(501) },
    });
    click(view, "Use this mapping");
    expect(view.getByText("Check the reason")).toBeTruthy();
    expect(view.getAllByText(MAPPING_REFUSED.reason_too_long)).toHaveLength(2);
    expect(sent).not.toHaveBeenCalled();
  });

  it("lets a choice be taken back before it is used", async () => {
    answers.mapping = found(second);
    const view = await section();
    await choose(view, "Ada Field", "Water Fund");
    await choose(view, "Ada Field", "No fund");
    expect(view.queryByRole("button", { name: REVIEW })).toBeNull();
  });

  it("forgets a choice that was taken back when somebody else changes that missionary", async () => {
    answers.mapping = found(second);
    const view = await section();
    await choose(view, "Ada Field", "Water Fund");
    await choose(view, "Ben Shore", "Water Fund");
    await choose(view, "Ben Shore", "General Fund");
    answers.mapping = found({
      ...second,
      version: 2,
      missionaries: [ada, { ...ben, fundId: WATER }],
      versions: [versionTwo, versionOne],
    });
    await reread();
    await waitFor(() => {
      expect(view.getByText(/Version 2, used since/u)).toBeTruthy();
    });
    expect(view.queryByText("For general use")).toBeNull();
    click(view, REVIEW);
    giveReason(view);
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      expectedVersion: 2,
      changes: [{ missionaryId: ADA, fundId: WATER }],
    });
  });

  it("offers nothing to use while nothing changed", async () => {
    answers.mapping = found(second);
    const view = await section();
    expect(view.queryByRole("button", { name: REVIEW })).toBeNull();
    await choose(view, "Ada Field", "Water Fund");
    expect(view.getByRole("button", { name: REVIEW })).toBeTruthy();
  });

  it("keeps the choices when somebody else changed the mapping first", async () => {
    const view = await changing();
    answers.write = refused("stale", MAPPING_CHANGED, 409);
    answers.mapping = found({
      ...second,
      version: 2,
      versions: [{ ...versionTwo, reason: "Another reason" }, versionOne],
    });
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText("Your mapping wasn’t used")).toBeTruthy();
    });
    expect(view.getByText(MAPPING_CHANGED)).toBeTruthy();
    expect(view.getByText("For a specific purpose")).toBeTruthy();
    await focused();
    click(view, REVIEW);
    expect(view.getByText("Water Fund")).toBeTruthy();
  });

  it("closes a review the moment the mapping under it changes", async () => {
    const view = await changing();
    answers.mapping = found({
      ...second,
      version: 2,
      versions: [versionTwo, versionOne],
    });
    await reread();
    await waitFor(() => {
      expect(view.getByText("This mapping changed")).toBeTruthy();
    });
    expect(view.queryByRole("button", { name: "Use this mapping" })).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("closes a review when another missionary's fund closes, because its count of missing funds is old", async () => {
    const view = await changing();
    answers.mapping = found({
      ...second,
      missionaries: second.missionaries.map((missionary) => ({
        ...missionary,
        needs: missionary.id === BEN ? "fund_closed" : missionary.needs,
      })),
    });
    await reread();
    await waitFor(() => {
      expect(view.getByText("This mapping changed")).toBeTruthy();
    });
    expect(view.queryByRole("button", { name: "Use this mapping" })).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("closes a review when a chosen fund closes, and never opens it again by itself", async () => {
    answers.mapping = found(second);
    const view = await section();
    await choose(view, "Ada Field", "Water Fund");
    await choose(view, "Ben Shore", "No fund");
    click(view, REVIEW);
    giveReason(view);
    answers.mapping = found({
      ...second,
      funds: second.funds.map((fund) => ({
        ...fund,
        isActive: fund.id !== WATER,
      })),
    });
    await reread();
    await waitFor(() => {
      expect(view.getByText("This mapping changed")).toBeTruthy();
    });
    expect(view.queryByRole("button", { name: "Use this mapping" })).toBeNull();
    expect(view.queryByText(/Water Fund/u)).toBeNull();
    expect(view.queryByText("Closed in Giving")).toBeNull();
    answers.mapping = found(second);
    await reread();
    await waitFor(() => {
      expect(view.getByText("Water Fund")).toBeTruthy();
    });
    expect(view.queryByRole("button", { name: "Use this mapping" })).toBeNull();
    expect(view.getByRole("button", { name: REVIEW })).toBeTruthy();
  });

  it("closes a review when the gift rules stop applying, and leaves it closed once they apply again", async () => {
    const view = await changing();
    answers.mapping = found({ ...second, policyConfirmed: false });
    await reread();
    await waitFor(() => {
      expect(view.getByText("Confirm your gift rules first")).toBeTruthy();
    });
    expect(view.queryByRole("button", { name: "Use this mapping" })).toBeNull();
    expect(view.queryByText("This mapping changed")).toBeNull();
    answers.mapping = found(second);
    await reread();
    await waitFor(() => {
      expect(view.getByRole("button", { name: REVIEW })).toBeTruthy();
    });
    expect(view.queryByRole("button", { name: "Use this mapping" })).toBeNull();
  });

  it("retries a lost answer as the same command", async () => {
    const view = await changing();
    answers.write = lost;
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText("Your mapping isn’t confirmed")).toBeTruthy();
    });
    answers.write = used(2);
    answers.mapping = found(stored);
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText("Ready")).toBeTruthy();
    });
    const [one, two] = sent.mock.calls.map(([body]) => body);
    expect(two).toEqual(one);
  });

  it("treats a lost answer as used when the new mapping is there", async () => {
    const view = await changing();
    answers.write = lost;
    answers.mapping = found(stored);
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText("Ready")).toBeTruthy();
    });
    expect(view.queryByRole("alert")).toBeNull();
    await focused();
  });

  it("doesn't take another person's mapping for its own after a lost answer", async () => {
    const view = await changing();
    answers.write = lost;
    answers.mapping = found({ ...stored, missionaries: [adaIn(GENERAL), ben] });
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText("Your mapping wasn’t used")).toBeTruthy();
    });
    expect(view.getByText(MAPPING_CHANGED)).toBeTruthy();
  });

  it("doesn't take a mapping that also assigns others for its own after a lost answer", async () => {
    const unassigned: MappingMissionary = {
      ...ben,
      fundId: null,
      needs: "not_assigned",
    };

    answers.mapping = found({ ...first, missionaries: [ada, unassigned] });
    const view = await section();
    await choose(view, "Ada Field", "Water Fund");
    click(view, REVIEW);
    answers.write = lost;
    answers.mapping = found({
      ...first,
      version: 1,
      missionaries: [adaIn(WATER), ben],
      versions: [versionOne],
    });
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText("Your mapping wasn’t used")).toBeTruthy();
    });
    expect(view.getByText(MAPPING_CHANGED)).toBeTruthy();
  });

  it("claims nothing when a later mapping hides what became of a lost answer", async () => {
    const view = await changing();
    answers.write = lost;
    answers.mapping = found({
      ...stored,
      version: 3,
      versions: [{ ...versionTwo, version: 3 }, versionTwo, versionOne],
    });
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText("Your mapping isn’t confirmed")).toBeTruthy();
    });
    expect(view.getByText(/has changed since/u)).toBeTruthy();
  });

  it("drops a fund that closed meanwhile and says to choose another", async () => {
    const view = await changing();
    answers.write = refused("fund_closed", MAPPING_REFUSED.fund_closed, 422);
    answers.mapping = found({
      ...second,
      funds: second.funds.filter(({ id }) => id === GENERAL),
    });
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText(MAPPING_REFUSED.fund_closed)).toBeTruthy();
    });
    expect(view.queryByRole("button", { name: REVIEW })).toBeNull();
  });

  it("shows an assigned fund that was closed as something to fix", async () => {
    answers.mapping = found({
      ...second,
      missionaries: [{ ...ben, needs: "fund_closed" }],
      funds: first.funds.map((fund) => ({
        ...fund,
        isActive: fund.id !== GENERAL,
      })),
    });
    const view = await section();
    expect(view.getByText("Fund closed")).toBeTruthy();
    expect(view.getByText("Closed in Giving")).toBeTruthy();
    expect(view.getByText("No gifts are waiting.")).toBeTruthy();
  });

  it("finds a missionary by the name it shows, and tells equal names apart", async () => {
    answers.mapping = found({
      ...first,
      missionaries: [
        ada,
        { ...ada, id: BEN, name: "Name withheld" },
        { ...ben, id: BEN.replace("b1", "b3"), name: "Name withheld" },
      ],
    });
    const view = await section();
    fireEvent.change(view.getByRole("searchbox"), {
      target: { value: " WITHHELD " },
    });
    expect(listed(view)).toHaveLength(2);
    expect(view.getByText("Name withheld (b1000000)")).toBeTruthy();
    expect(view.getByText("Name withheld (b3000000)")).toBeTruthy();
    expect(view.getByText("Showing 2 of 2")).toBeTruthy();
    fireEvent.change(view.getByRole("searchbox"), {
      target: { value: "Nobody" },
    });
    expect(view.getByText("No missionary has that name.")).toBeTruthy();
  });

  it("finds a missionary with or without the accents in the name", async () => {
    answers.mapping = found({
      ...first,
      missionaries: [{ ...ada, name: "Ana Quiñones" }, ben],
    });
    const view = await section();

    for (const typed of ["quinones", "Quiñones"]) {
      fireEvent.change(view.getByRole("searchbox"), {
        target: { value: typed },
      });
      expect(view.getByText("Showing 1 of 1")).toBeTruthy();
      expect(listed(view)).toHaveLength(1);
    }
  });

  it("shows a long list a part at a time", async () => {
    answers.mapping = found({
      ...first,
      missionaries: Array.from({ length: 30 }, (_, index) => ({
        ...ada,
        id: `${ADA}-${index}`,
        name: `Worker ${index}`,
      })),
    });
    const view = await section();
    expect(listed(view)).toHaveLength(25);
    click(view, "Show more");
    expect(listed(view)).toHaveLength(30);
    expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("waits for confirmed gift rules before it offers a choice", async () => {
    answers.mapping = found({ ...first, policyConfirmed: false });
    const view = await section();
    expect(view.getByText("Confirm your gift rules first")).toBeTruthy();
    expect(view.queryByRole("combobox")).toBeNull();
    expect(view.queryByRole("button", { name: REVIEW })).toBeNull();
  });

  it("lets staff without the right read, and offers them no change", async () => {
    answers.capabilities = ["accounting.view"];
    answers.mapping = found(second);
    const view = await section();
    expect(view.getByText("General Fund")).toBeTruthy();
    expect(view.getByText("No fund yet")).toBeTruthy();
    expect(view.queryByRole("combobox")).toBeNull();
    expect(view.queryByRole("button", { name: REVIEW })).toBeNull();
    expect(view.getByText(/can choose these funds/u)).toBeTruthy();
  });

  it("says there is nothing to assign, and that a fund is missing", async () => {
    answers.mapping = found({ ...first, missionaries: [] });
    const view = await section();
    expect(view.getByText(/has no missionaries/u)).toBeTruthy();
    expect(view.queryByRole("searchbox")).toBeNull();
    expect(view.getByRole("button", { name: REVIEW })).toBeTruthy();
    cleanup();
    client.clear();
    answers.mapping = found({ ...first, funds: [] });
    expect(
      (await section()).getByText("There’s no fund to choose"),
    ).toBeTruthy();
  });

  it("asks and loads nothing when the books are not in Asym", async () => {
    answers.books = json({ state: "found", books: notManaged });
    const view = show();
    await waitFor(() => {
      expect(
        view.getAllByText("Not managed in Asym").length,
      ).toBeGreaterThanOrEqual(2);
    });
    expect(view.queryByRole("region", { name: TITLE })).toBeNull();
    expect(asked).not.toHaveBeenCalledWith(`${URL}/mapping`);
  });

  it("asks nothing when the mapping itself says it is not needed", async () => {
    answers.mapping = json({ state: "not_needed" });
    const view = show();
    await view.findByRole("region", { name: "What accounting can use" });
    await waitFor(() => {
      expect(view.queryByRole("region", { name: TITLE })).toBeNull();
    });
    expect(document.body.textContent).not.toMatch(/fund for|mapping/iu);
  });

  it("offers a second try when the funds can't load, and keeps the last reading", async () => {
    const unread = json({ error: "No" }, { status: 503 });
    answers.mapping = unread;
    const view = await section();
    expect(view.getByText("These funds couldn’t load")).toBeTruthy();
    answers.mapping = found(first);
    click(view, "Try again");
    await waitFor(() => {
      expect(view.getByText("Ada Field")).toBeTruthy();
    });
    answers.mapping = unread;
    await reread();
    await waitFor(() => {
      expect(view.getByText("This may be out of date")).toBeTruthy();
    });
    expect(view.getByText("Ada Field")).toBeTruthy();
  });

  it("says a mapping is in use when only the reread failed", async () => {
    const view = await changing();
    answers.write = used(2);
    answers.mapping = json({ error: "No" }, { status: 503 });
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText("Your mapping is in use")).toBeTruthy();
    });
  });

  it("explains a refused right in its own words", async () => {
    const view = await changing();
    answers.write = json(
      { error: "Forbidden" },
      { status: 403, headers: { "x-asym-route-refusal": "1" } },
    );
    click(view, "Use this mapping");
    await waitFor(() => {
      expect(view.getByText(/active assignment can’t do this/u)).toBeTruthy();
    });
  });

  it("shows who used which version and why", async () => {
    answers.mapping = found(stored);
    const view = await section();
    expect(view.getByText(/Version 2, used since/u).textContent).toContain(
      "Cy Finance",
    );
    expect(view.getByText("Why it changed: Our board agreed.")).toBeTruthy();
    expect(
      within(view.getByRole("list", { name: "Earlier versions" })).getByText(
        /Version 1/u,
      ),
    ).toBeTruthy();
  });
});
