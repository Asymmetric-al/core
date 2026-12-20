// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RunMacroPopover } from "../../../../../../../apps/admin/features/support-hub/components/macros/RunMacroPopover";

import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

import { supportConversation } from "../support-conversation";

const macroConversation = { ...supportConversation, id: "conversation" };

function macroQueries() {
  const queries = supportQueries();
  queries.client.setQueryData(keys.agents, []);
  queries.client.setQueryData(keys.cannedResponses, []);
  queries.client.setQueryData(keys.conversations, [macroConversation]);

  return queries;
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(cleanup);

test("links successful empty macros to setup", () => {
  const { client, staffWrapper } = macroQueries();
  client.setQueryData(keys.macros, []);
  render(<RunMacroPopover conversation={macroConversation} />, {
    wrapper: staffWrapper,
  });
  expect(
    screen.getByRole("link", { name: "Set up macros" }).getAttribute("href"),
  ).toBe("/support/settings/macros");
});

test("retries errors instead of claiming no macros exist", async () => {
  const { staffWrapper, fetchSupport } = macroQueries();
  fetchSupport
    .mockResolvedValueOnce(
      Response.json({ error: "Unavailable" }, { status: 500 }),
    )
    .mockResolvedValueOnce(Response.json({ macros: [] }));
  render(<RunMacroPopover conversation={macroConversation} />, {
    wrapper: staffWrapper,
  });
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
    "/api/admin/support/macros",
    expect.anything(),
  );
  fetchSupport.mockClear();
  fireEvent.click(retry);
  expect(screen.queryByRole("link", { name: "Set up macros" })).toBeNull();
  await waitFor(() =>
    expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
      "/api/admin/support/macros",
      expect.anything(),
    ),
  );
  await expect(
    screen.findByRole("link", { name: "Set up macros" }),
  ).resolves.toBeTruthy();
});

test("announces loading without empty setup guidance", () => {
  const { staffWrapper, fetchSupport } = macroQueries();
  const pending = pendingSupportResponse();
  fetchSupport.mockReturnValueOnce(pending.promise);
  render(<RunMacroPopover conversation={macroConversation} />, {
    wrapper: staffWrapper,
  });
  expect(screen.getByRole("status").textContent).toContain("Loading macros");
  expect(screen.queryByRole("link", { name: "Set up macros" })).toBeNull();
});
