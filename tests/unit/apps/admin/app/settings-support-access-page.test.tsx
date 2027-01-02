// @vitest-environment jsdom
import type { SupportVisit } from "@asym/api/admin/operator-support/contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import SupportAccessPage from "../../../../../apps/admin/app/(app)/settings/support-access/page-client";
import { nextReadIn } from "../../../../../apps/admin/app/(app)/settings/support-access/support-access-api";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import { SUPPORT_RESOURCE_NAMES } from "@asym/api/admin/operator-support/contract";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const LIVE: SupportVisit = {
  grantId: "00000000-0000-4000-8000-0000000000c1",
  operatorName: "Robin Example",
  reason: "Receipts are late",
  state: "open",
  openedAt: "2099-01-01T10:00:00+00:00",
  expiresAt: "2099-01-01T10:15:00+00:00",
  endedAt: null,
};

const PAST: SupportVisit = {
  ...LIVE,
  grantId: "00000000-0000-4000-8000-0000000000c2",
  operatorName: null,
  reason: "A fund was missing",
  state: "expired",
  openedAt: "2026-12-01T10:00:00+00:00",
  expiresAt: "2026-12-01T10:15:00+00:00",
};

const sent = vi.fn<(path: string, body: unknown) => void>();

let visits: SupportVisit[] = [];
let readable = true;
let endAnswer: () => Response;

function answer(url: string, init?: RequestInit) {
  if (url === "/api/auth/session") {
    return Response.json({
      user: { id: "staff", email: "staff@example.test" },
    });
  }

  if (init?.method === "POST") {
    sent(url, init.body);

    return endAnswer();
  }

  return readable
    ? Response.json({ scope: SUPPORT_RESOURCE_NAMES, visits })
    : new Response("", { status: 503 });
}

function show(capabilities = ["people.manage_members"]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => answer(url, init)),
  );

  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MCProvider
        initialState={createMCBootstrapState({
          userId: "staff",
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: "staff@example.test",
          role: "admin",
          capabilities,
        })}
      >
        <SupportAccessPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

const openRow = () =>
  screen.findByRole("listitem", { name: LIVE.operatorName ?? "" });

async function askToEnd() {
  fireEvent.click(
    await screen.findByRole("button", { name: "End access of Robin Example" }),
  );

  return await screen.findByRole("alertdialog");
}

const confirmIn = (dialog: HTMLElement) =>
  fireEvent.click(within(dialog).getByRole("button", { name: "End access" }));

beforeEach(() => {
  visits = [LIVE, PAST];
  readable = true;

  endAnswer = () => {
    visits = [
      { ...LIVE, state: "ended", endedAt: "2099-01-01T10:05:00+00:00" },
      PAST,
    ];

    return Response.json({
      grantId: LIVE.grantId,
      outcome: "ended",
      endedAt: "2099-01-01T10:05:00+00:00",
    });
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("shows who is in now, why and until when, apart from the earlier visits", async () => {
  show();
  const row = await openRow();
  expect(row.textContent).toContain("Receipts are late");
  expect(row.textContent).toContain("Open now");
  expect(row.textContent).toMatch(/Ends by itself.*2099/);

  const earlier = screen.getByRole("region", { name: "Earlier" });
  const past = within(earlier).getByRole("listitem");
  expect(past.textContent).toContain("An Asym operator");
  expect(past.textContent).toContain("A fund was missing");
  expect(past.textContent).toMatch(/Ran out.*2026/);
  expect(within(earlier).queryByRole("button")).toBeNull();
});

test("says why access stopped when its operator left the operator list", async () => {
  visits = [{ ...PAST, state: "withdrawn" }];
  show();
  const earlier = await screen.findByRole("region", { name: "Earlier" });
  expect(within(earlier).getByText("Stopped").tagName).toBe("DT");
  expect(
    within(earlier).getByText("This person is no longer an Asym operator")
      .tagName,
  ).toBe("DD");
  expect(screen.getByText("Nobody from Asym has access now")).toBeTruthy();
});

test("says what someone with access can read, and that they can't change anything", async () => {
  show();
  await openRow();
  const scope = screen.getByRole("region", { name: "What they can see" });
  expect(within(scope).getAllByRole("listitem")).toHaveLength(
    SUPPORT_RESOURCE_NAMES.length,
  );
  expect(scope.textContent).toContain("They can’t change anything.");
});

test("ends access only after the administrator confirms, then reads the list again", async () => {
  show();
  const dialog = await askToEnd();
  expect(dialog.textContent).toContain("End the access of Robin Example?");
  expect(sent).not.toHaveBeenCalled();

  confirmIn(dialog);

  await screen.findByText("Nobody from Asym has access now");
  expect(sent.mock.calls).toEqual([
    [`/api/admin/support-access/${LIVE.grantId}/end`, undefined],
  ]);
  const earlier = screen.getByRole("region", { name: "Earlier" });
  expect(earlier.textContent).toContain("Ended early");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test("leaves access alone when the administrator cancels", async () => {
  show();
  const dialog = await askToEnd();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(sent).not.toHaveBeenCalled();
});

test("says so when access couldn't be ended, and keeps showing it as open", async () => {
  endAnswer = () =>
    Response.json(
      { error: "This support access wasn't found." },
      { status: 404 },
    );
  show();
  const dialog = await askToEnd();
  confirmIn(dialog);

  await within(dialog).findByText("This support access wasn't found.");
  expect(screen.getByText("Receipts are late")).toBeTruthy();
});

test("never shows a list that couldn't be read as empty", async () => {
  readable = false;
  show();
  await screen.findByText("Support access didn’t load");
  expect(screen.queryByText("Nobody from Asym has access now")).toBeNull();

  readable = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await expect(openRow()).resolves.toBeTruthy();
});

test("is not there for staff who don't administer the organization", () => {
  vi.spyOn(console, "error").mockReturnValue(undefined);
  expect(() => show(["admin.dashboard.access"])).toThrow("NEXT_HTTP_ERROR");
});

test("reads again just after the next access runs out, and every half minute at least", () => {
  const now = Date.parse("2099-01-01T10:14:50+00:00");
  expect(nextReadIn([LIVE, PAST], now)).toBe(11_000);
  expect(nextReadIn([LIVE], now - 10 * 60_000)).toBe(30_000);
  expect(nextReadIn([LIVE], now + 60_000)).toBe(1000);
  expect(nextReadIn([PAST], now)).toBe(30_000);
  expect(nextReadIn(undefined, now)).toBe(30_000);
});
