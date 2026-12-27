// @vitest-environment jsdom

import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import DonorSettingsPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page-client";
import { renderWithDrafts as render } from "../../fixtures/retained-drafts";

const NEWS =
  "Stories, newsletters and the occasional appeal from the organization.";

const sent: unknown[] = [];

interface Refusal {
  error: string;
  code?: string;
}

const refusals: Refusal[] = [];

async function openEmailTab(flags: {
  doNotEmail: boolean;
  newsOptOut: boolean;
}) {
  const client = getQueryClient();
  client.setQueryDefaults(["donor", "portal"], {
    staleTime: Infinity,
    retry: false,
  });
  client.setQueryData(["donor", "portal"], {
    profile: {
      displayName: "Fixture Donor",
      email: "fixture@example.test",
      phone: null,
      avatarUrl: null,
    },
    donor: { ...flags, givingPreferences: {}, address: null },
  });
  render(
    <QueryClientProvider client={client}>
      <DonorSettingsPage />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const panel = await screen.findByRole("tabpanel", {
    name: "Email & privacy",
  });

  const news = within(panel).getByRole("switch", { name: "News and appeals" });

  const described = document.querySelector(
    `#${CSS.escape(news.getAttribute("aria-describedby") ?? "")}`,
  );

  return { panel, news, description: described?.textContent };
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    if (path === "/api/auth/session?profile=1") {
      return Response.json({ user: { id: "donor", email: null } });
    }

    if (path === "/api/donor/portal" && init.method === "PATCH") {
      sent.push(JSON.parse(z.string().parse(init.body)));

      return Response.json(refusals[0] ?? { error: "Not saved" }, {
        status: 400,
      });
    }

    throw new Error(`Unexpected request ${path}`);
  });
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  sent.length = 0;
  refusals.length = 0;
});

test("shows news as on, and says that receipts do not depend on it", async () => {
  const { panel, news, description } = await openEmailTab({
    doNotEmail: false,
    newsOptOut: false,
  });

  expect(news.getAttribute("aria-checked")).toBe("true");
  expect(description).toBe(NEWS);
  expect(
    within(panel).getByText(
      "Receipts and account emails don’t depend on this choice.",
    ),
  ).toBeTruthy();

  fireEvent.click(news);
  await waitFor(() => expect(sent).toEqual([{ newsOptOut: true }]));
});

test("shows news as off after the donor's own choice, without a word about receipts being stopped", async () => {
  const { news, description } = await openEmailTab({
    doNotEmail: false,
    newsOptOut: true,
  });

  expect(news.getAttribute("aria-checked")).toBe("false");
  expect(description).toBe(NEWS);

  fireEvent.click(news);
  await waitFor(() => expect(sent).toEqual([{ newsOptOut: false }]));
});

test("shows news as off for do-not-email, and says what that means for receipts", async () => {
  const { panel, news, description } = await openEmailTab({
    doNotEmail: true,
    newsOptOut: false,
  });

  expect(news.getAttribute("aria-checked")).toBe("false");
  expect(description).toBe(
    `${NEWS} Receipts are not emailed to you while your record is marked do-not-email. Turning this on removes that mark. You can still download your receipts.`,
  );
  expect(
    within(panel).getByText("Account emails don’t depend on this choice."),
  ).toBeTruthy();
  expect(within(panel).queryByText(/Receipts and account emails/)).toBeNull();

  fireEvent.click(news);
  await waitFor(() => expect(sent).toEqual([{ newsOptOut: false }]));
});

test("says why nothing was saved when Core has no address for the donor", async () => {
  refusals.push({
    error:
      "We can’t find one email address for your giving record, so this choice can’t be saved.",
    code: "no_email_address",
  });

  const { panel, news } = await openEmailTab({
    doNotEmail: false,
    newsOptOut: false,
  });

  fireEvent.click(news);

  const alert = await within(panel).findByRole("alert");
  expect(alert.textContent).toBe(
    "We can’t find one email address for your giving record, so this choice can’t be saved.",
  );
  expect(news.getAttribute("aria-checked")).toBe("true");
});
