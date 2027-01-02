// @vitest-environment jsdom
import { createHash } from "node:crypto";

import {
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import { AuditorExportPage } from "../../../../../apps/admin/app/(app)/accounting/reports/auditor/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ACCOUNTING_AUTHORITIES,
  accountingSourceSchema,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type {
  AccountingPeriods,
  Period,
} from "../../../../../packages/api/src/admin/accounting/periods-answer";
import { HELD_BOOKS } from "./accounting-book-check-fixture";
import { ENTITY } from "./accounting-chart-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ROUTE = "/api/admin/accounting";

const FILE = `${ROUTE}/auditor-export`;

const CLOSED: Period["changes"][number] = {
  sequence: 24,
  fromState: "soft_closed",
  toState: "hard_closed",
  reason: "All agrees.",
  changedAt: "2026-02-03T10:00:00Z",
  changedByName: "Ada Finance",
  commandId: "aaaaaaaa-0000-4000-8000-000000000000",
};

const pad = (value: number) => String(value).padStart(2, "0");

const month = (
  year: number,
  place: number,
  extra: Partial<Period> = {},
): Period => ({
  periodStart: `${year}-${pad(place)}-01`,
  periodEnd: new Date(Date.UTC(year, place, 0)).toISOString().slice(0, 10),
  fiscalYearStart: `${year}-01-01`,
  numberInYear: place,
  state: "open",
  outOfDate: false,
  softCloseRefusal: "period_not_over",
  sharedCosts: [],
  changes: [],
  ...extra,
});

const months = (year: number, extra: Partial<Period> = {}) =>
  Array.from({ length: 12 }, (_, index) => month(year, index + 1, extra));

const HARD: Partial<Period> = {
  state: "hard_closed",
  softCloseRefusal: "period_is_hard_closed",
  changes: [CLOSED],
};

const shown: AccountingPeriods = {
  legalEntityId: ENTITY,
  state: "native",
  today: "2026-04-10",
  revision: 24,
  twoPeople: false,
  mayOpenFully: false,
  periods: [
    ...months(2024, HARD).slice(0, 10),
    month(2024, 11, { ...HARD, state: "soft_closed" }),
    month(2024, 12, { ...HARD, outOfDate: true }),
    ...months(2025, HARD),
    ...months(2026),
  ],
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (extra: Partial<AccountingPeriods> = {}) =>
  json({ state: "found", periods: { ...shown, ...extra } });

const BYTES = "a small file";

const DIGEST = createHash("sha256").update(BYTES).digest("hex");

const sentFile =
  (bytes = BYTES, digest = DIGEST): Answer =>
  () =>
    Promise.resolve(
      new Response(bytes, {
        headers: {
          "content-disposition":
            'attachment; filename="auditor-export-2025.zip"',
          "content-type": "application/zip",
          "x-asym-sha256": digest,
        },
      }),
    );

const doorway = json({
  state: "found",
  doorway: {
    view: "ready_for_accounting",
    legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
    setup: {
      status: "started",
      revision: 1,
      startedAt: "2026-01-02T10:00:00Z",
    },
    freshness: { observedAt: "2026-04-10T10:05:00Z", basis: "projection" },
    authorities: ACCOUNTING_AUTHORITIES,
    sources: accountingSourceSchema.shape.source.options.map((source) => ({
      source,
      status: "ready",
    })),
  },
});

interface Answers {
  capabilities: string[];
  doorway: Answer;
  periods: Answer;
  file: Answer;
  bookCheck: Answer;
}

const usual: Answers = {
  capabilities: ["accounting.view"],
  doorway,
  periods: found(),
  file: sentFile(),
  bookCheck: json({ state: "blocked", reason: "setup_not_started" }),
};

const answers = { ...usual };

const asked = vi.fn<(address: string) => void>();

const saved = vi.fn<(name: string) => void>();

const answerTo = (path: string): Answer => {
  switch (path) {
    case ROUTE: {
      return answers.doorway;
    }

    case `${ROUTE}/periods`: {
      return answers.periods;
    }

    case FILE: {
      return answers.file;
    }

    case `${ROUTE}/book-check`: {
      return answers.bookCheck;
    }

    default: {
      return json({ user: { id: "staff", email: "staff@example.test" } });
    }
  }
};

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  Object.assign(answers, usual);
  asked.mockReset();
  saved.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", (given: string) => {
    const url = new URL(given, "http://localhost");
    asked(`${url.pathname}${url.search}`);

    return answerTo(url.pathname)();
  });
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: () => "blob:file",
      revokeObjectURL() {},
    }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function save(this: HTMLAnchorElement) {
      saved(this.download);
    },
  );
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Providers = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>
    <MCProvider
      initialState={createMCBootstrapState({
        userId: "staff",
        tenantId: "11111111-1111-4111-8111-111111111111",
        email: "staff@example.test",
        role: "finance",
        capabilities: answers.capabilities,
      })}
    >
      {children}
    </MCProvider>
  </QueryClientProvider>
);

const show = () => render(<AuditorExportPage />, { wrapper: Providers });

type View = ReturnType<typeof show>;

const yearOf = async (view: View, name: string) =>
  within(await view.findByRole("listitem", { name }));

const YEAR_2025 = "January 1, 2025 to December 31, 2025";

const YEAR_2024 = "January 1, 2024 to December 31, 2024";

const YEAR_2026 = "January 1, 2026 to December 31, 2026";

const press = async (view: View) => {
  const year = await yearOf(view, YEAR_2025);
  const button = year.getByRole("button", { name: /Download the file/u });
  fireEvent.click(button);

  return { year, button };
};

describe("AL-3702: the page with the file for the auditor", () => {
  it("lists the years, newest first, and offers the file only for a closed one", async () => {
    const view = show();
    await yearOf(view, YEAR_2025);

    expect(
      view
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toStrictEqual([YEAR_2026, YEAR_2025, YEAR_2024]);
    expect(
      view
        .getAllByRole("button", { name: /Download/u })
        .map((button) => button.getAttribute("aria-label")),
    ).toStrictEqual([
      `Download the file for ${YEAR_2025}`,
      `Download totals by region for ${YEAR_2025}`,
    ]);
    expect(
      (await yearOf(view, YEAR_2025)).getByText("Ready to download"),
    ).toBeTruthy();
  });

  it("warns before a separate download of totals by region", async () => {
    const year = await yearOf(show(), YEAR_2025);

    const button = year.getByRole("button", {
      name: /Download totals by region/u,
    });

    const warning = year.getByText(/where a worker lives/u);
    expect(button.getAttribute("aria-describedby")).toBe(warning.id);
    fireEvent.click(button);
    await waitFor(() =>
      expect(asked).toHaveBeenCalledWith(
        `${FILE}?legalEntityId=${ENTITY}&yearStart=2025-01-01&file=regions`,
      ),
    );
    await year.findByText(DIGEST);
    expect(year.queryByText(/Give it to your auditor too/u)).toBeNull();
    expect(year.getByText(/Totals by region were downloaded/u)).toBeTruthy();
  });

  it("names the months that keep a year open and says why, with the way to them", async () => {
    const year = await yearOf(show(), YEAR_2024);

    expect(year.getByText("Not closed yet")).toBeTruthy();
    expect(
      year.getAllByRole("listitem").map((item) => item.textContent),
    ).toStrictEqual([
      "November 2024 is soft closed. Close it for good.",
      "December 2024 is out of date, because an earlier month was reopened. Close it again.",
    ]);
    expect(
      year
        .getByRole("link", { name: "Go to your months" })
        .getAttribute("href"),
    ).toMatch(/^\/accounting#/u);
  });

  it("says when a year that still runs can be ready, without a list of twelve months", async () => {
    const year = await yearOf(show(), YEAR_2026);

    expect(year.queryAllByRole("listitem")).toStrictEqual([]);
    expect(
      year.getByText(
        "This year isn’t over yet. The file is ready once every month of it is closed for good.",
      ),
    ).toBeTruthy();
  });

  it("says before the download what is in the file and what staff typed", async () => {
    const view = show();
    await yearOf(view, YEAR_2025);

    const before = within(
      view.getByRole("region", { name: "Before you send it" }),
    );

    expect(before.getByText(/reasons, references/u).textContent).toContain(
      "exactly as your staff typed them",
    );
    expect(
      before.getByText(/no donor names, tax numbers, bank account/u),
    ).toBeTruthy();
    expect(
      view.getByRole("region", { name: "What the file holds" }),
    ).toBeTruthy();
  });

  it("says that the file is being made, keeps the focus and takes no second press", async () => {
    let send: (answer: Response) => void = () => undefined;
    answers.file = async () =>
      await new Promise<Response>((resolve) => {
        send = resolve;
      });
    const view = show();
    const { year, button } = await press(view);

    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(year.getByRole("status").textContent).toContain(
      "Asym is making the file.",
    );
    fireEvent.click(button);
    expect(
      asked.mock.calls.flat().filter((one) => one.startsWith(FILE)),
    ).toHaveLength(1);

    send(await sentFile()());
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  });

  it("saves the file and shows its digest", async () => {
    const view = show();
    const { year } = await press(view);

    await waitFor(() =>
      expect(saved).toHaveBeenCalledExactlyOnceWith("auditor-export-2025.zip"),
    );
    await expect(year.findByText(DIGEST)).resolves.toBeTruthy();
    expect(year.getByRole("status").textContent).toContain(
      "The file was downloaded.",
    );
    expect(asked).toHaveBeenCalledWith(
      `${FILE}?legalEntityId=${ENTITY}&yearStart=2025-01-01`,
    );
  });

  it("saves nothing when the file that arrived isn't the one that was made", async () => {
    answers.file = sentFile("half");
    const view = show();
    const { year } = await press(view);

    expect((await year.findByRole("alert")).textContent).toContain(
      "The whole file didn’t arrive, so nothing was saved. Try again.",
    );
    expect(saved).not.toHaveBeenCalled();
    expect(year.queryByText(DIGEST)).toBeNull();
  });

  it.each([
    [
      "the reason of a refusal",
      json(
        {
          code: "books_unproven",
          error: "Debits and credits aren’t equal in every fund.",
        },
        { status: 422 },
      ),
      "Debits and credits aren’t equal in every fund.",
    ],
    [
      "that somebody reopened the year",
      json(
        { code: "export_changed", error: "This year was reopened." },
        { status: 409 },
      ),
      "This year was reopened.",
    ],
    [
      "that it couldn't be made",
      json({ code: "unavailable", error: "raw words" }, { status: 503 }),
      "The file couldn’t be made, so nothing was downloaded. Try again.",
    ],
    [
      "that the connection was lost",
      () => Promise.reject(new TypeError("Failed to fetch")),
      "The connection was lost, so nothing was saved. Try again.",
    ],
    [
      "that the session ended",
      json({ error: "Unauthorized" }, { status: 401 }),
      "Your session has ended. Sign in again, then download the file.",
    ],
  ])("says %s, and can try again", async (_, answer, words) => {
    answers.file = answer;
    const view = show();
    const { year, button } = await press(view);

    expect((await year.findByRole("alert")).textContent).toContain(words);
    expect(saved).not.toHaveBeenCalled();

    answers.file = sentFile();
    fireEvent.click(button);
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(year.queryByRole("alert")).toBeNull();
  });

  it("reads the months again after a refusal, so the year shows what it needs", async () => {
    answers.file = json(
      { code: "year_not_closed", error: "Not every month is closed." },
      { status: 409 },
    );
    const view = show();
    const { year } = await press(view);
    answers.periods = found({
      periods: shown.periods.map((one) =>
        one.periodStart === "2025-12-01"
          ? { ...one, state: "soft_closed" as const }
          : one,
      ),
    });

    await expect(year.findByText("Not closed yet")).resolves.toBeTruthy();
    expect(year.getByRole("alert").textContent).toContain(
      "Not every month is closed.",
    );
    expect(year.queryByRole("button")).toBeNull();
  });

  it("says that Asym doesn't keep the books, or that no year is there yet", async () => {
    answers.periods = found({ state: "external", periods: [] });
    await expect(
      show().findByText("Asym doesn’t keep these books"),
    ).resolves.toBeTruthy();
  });

  it("says when the years can't be read, and tries again", async () => {
    answers.periods = () => Promise.reject(new TypeError("Failed to fetch"));
    const view = show();
    await view.findByText("Your years couldn’t load");
    answers.periods = found();
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await expect(yearOf(view, YEAR_2025)).resolves.toBeTruthy();
  });

  it("says above the years that the books wait for a check", async () => {
    answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
    await expect(
      show().findByRole("link", { name: "Go to the check" }),
    ).resolves.toBeTruthy();
  });

  it("shows nothing of the books to a person without the right", async () => {
    answers.capabilities = [];
    await expect(
      show().findByText("No access to Accounting"),
    ).resolves.toBeTruthy();
    expect(
      asked.mock.calls.flat().filter((one) => one.startsWith(ROUTE)),
    ).toStrictEqual([]);
  });
});
