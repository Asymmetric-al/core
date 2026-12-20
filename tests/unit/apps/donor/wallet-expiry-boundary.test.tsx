// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import WalletPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/wallet/page-client";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

const decemberCard = {
  id: "pm_december",
  kind: "card",
  brand: "Visa",
  last4: "4242",
  expMonth: 12,
  expYear: 2026,
  isDefault: true,
  recurringGiftIds: [],
};

function answer(input: RequestInfo | URL): Response {
  const url = input instanceof Request ? input.url : String(input);

  if (url.endsWith("/api/donor/payment-methods")) {
    return Response.json({ status: "linked", methods: [decemberCard] });
  }

  if (url.endsWith("/api/donor/portal")) {
    return Response.json({
      portal: { recurringGifts: [], organizationWebsiteHost: null },
    });
  }

  throw new Error(`Unexpected request: ${url}`);
}

const card = () =>
  screen.getByRole("listitem", { name: "Visa ending in 4242" });

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  getQueryClient().clear();
  vi.stubGlobal("fetch", vi.fn(answer));
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("marks a December card Expired at local midnight on 1 January without remounting the wallet", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 23, 59) });
  render(
    <QueryProvider>
      <WalletPage />
    </QueryProvider>,
  );

  for (let step = 0; step < 5; step += 1) {
    await settle(10);
  }

  expect(within(card()).getByText("Expires soon")).toBeTruthy();
  expect(within(card()).queryByText("Expired")).toBeNull();

  await settle(60_000);

  expect(within(card()).getByText("Expired")).toBeTruthy();
  expect(within(card()).queryByText("Expires soon")).toBeNull();
});

test("leaves the expiry badge out of the server's HTML and hydrates to the browser's day without a mismatch", async () => {
  vi.useFakeTimers({
    now: new Date(2026, 11, 31, 23, 30),
    toFake: ["Date"],
  });
  getQueryClient().setQueryData(["donor", "wallet"], {
    status: "linked",
    methods: [decemberCard],
  });

  const tree = (
    <QueryProvider>
      <WalletPage />
    </QueryProvider>
  );

  const container = document.createElement("div");
  container.innerHTML = renderToString(tree);
  document.body.append(container);
  expect(container.textContent).toContain("Visa ending in 4242");
  expect(container.textContent).not.toContain("Expires soon");
  expect(container.textContent).not.toContain("Expired");

  const recoverable = vi.fn<(error: unknown) => void>();
  let root: ReturnType<typeof hydrateRoot> | undefined;

  try {
    vi.setSystemTime(new Date(2027, 0, 1, 0, 30));
    await act(async () => {
      root = hydrateRoot(container, tree, { onRecoverableError: recoverable });
    });
    expect(recoverable).not.toHaveBeenCalled();
    expect(within(card()).getByText("Expired")).toBeTruthy();
  } finally {
    await act(async () => root?.unmount());
    container.remove();
  }
});
