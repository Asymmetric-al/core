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
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { RunMacroPopover } from "../../../../../../../apps/admin/features/support-hub/components/macros/RunMacroPopover";

import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

import { supportConversation } from "../support-conversation";

const macroConversation = { ...supportConversation, id: "conversation" };

function macroQueries() {
  const queries = supportQueries();
  queries.client.setQueryData(keys.agents, []);
  queries.client.setQueryData(keys.cannedResponses, []);
  queries.client.setQueryData(keys.conversations, {
    conversations: [macroConversation],
  });

  return queries;
}

const scrollIntoView = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView",
);

beforeAll(() => {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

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

afterAll(() => {
  if (scrollIntoView) {
    Object.defineProperty(Element.prototype, "scrollIntoView", scrollIntoView);
  } else {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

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

test("keeps loaded macros usable beside Retry through a 500, then drops them on a 403", async () => {
  const { client, staffWrapper, fetchSupport } = macroQueries();
  client.setQueryData(keys.macros, [
    {
      id: "macro-1",
      tenantId: "tenant-1",
      name: "Thank the donor",
      description: null,
      actions: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ]);
  render(<RunMacroPopover conversation={macroConversation} />, {
    wrapper: staffWrapper,
  });

  const reload = async (status: number) => {
    fetchSupport.mockResolvedValueOnce(
      Response.json({ error: "Failed" }, { status }),
    );
    await act(async () => {
      await client.invalidateQueries({ queryKey: keys.macros });
    });
  };

  await reload(500);
  await expect(screen.findByText(/may be out of date/)).resolves.toBeTruthy();
  expect(screen.getByRole("option", { name: /Thank the donor/ })).toBeTruthy();
  expect(screen.queryByText("Loading macros…")).toBeNull();

  fetchSupport.mockResolvedValueOnce(
    Response.json({ error: "Denied" }, { status: 403 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await expect(screen.findByText("Macros couldn’t load")).resolves.toBeTruthy();
  expect(screen.queryByRole("option", { name: /Thank the donor/ })).toBeNull();
});
