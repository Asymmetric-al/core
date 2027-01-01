// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, expect, test } from "vitest";
import { StatsStrip } from "../../../../../../../apps/admin/features/support-hub/components/stats/StatsStrip";

import { getQueryClient } from "../../../../../../../packages/database/providers/query-client";
import { supportConversation } from "../support-conversation";
import {
  isUnassignedRead,
  pendingSupportResponse,
  supportQueries,
  unassignedAnswer,
} from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

configure({ asyncUtilTimeout: 10_000 });

afterEach(cleanup);

const cardStates = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-slot="metric-card"]'), (card) =>
    card.getAttribute("data-state"),
  );

test("Open counts new and previously answered conversations, including reopened threads", async () => {
  const { wrapper, fetchSupport } = supportQueries();

  const replied = {
    ...supportConversation,
    id: "replied",
    messageCount: 2,
    firstRespondedAt: "2026-04-15T12:05:00.000Z",
    lastMessageAt: "2026-04-15T12:05:00.000Z",
    lastMessageDirection: "outbound",
  };

  const reopened = {
    ...replied,
    id: "reopened",
    messageCount: 3,
    lastMessageAt: "2026-04-15T12:15:00.000Z",
    lastCustomerMessageAt: "2026-04-15T12:15:00.000Z",
    lastMessageDirection: "inbound",
  };

  fetchSupport.mockImplementation(async (path) =>
    isUnassignedRead(path)
      ? unassignedAnswer(path, [])
      : Response.json({
          conversations: [
            supportConversation,
            replied,
            reopened,
            { ...replied, id: "pending", status: "pending" },
          ],
        }),
  );

  render(<StatsStrip />, { wrapper });

  const open = screen
    .getByText("Open")
    .closest<HTMLElement>('[data-slot="metric-card"]');

  assert.isNotNull(open);
  await expect(within(open).findByText("3")).resolves.toBeTruthy();
  expect(within(open).getByText("New and ongoing")).toBeTruthy();
});

test("delegates loading and unavailable figures to shared MetricCard state", async () => {
  const { client, wrapper, fetchSupport } = supportQueries();
  const response = pendingSupportResponse();
  fetchSupport.mockImplementation(async () => (await response.promise).clone());
  const { container } = render(<StatsStrip />, { wrapper });
  expect(container.querySelectorAll('[data-slot="metric-card"]')).toHaveLength(
    4,
  );
  expect(
    [...container.querySelectorAll('[data-slot="metric-card"]')].every(
      (card) => card.getAttribute("data-state") === "loading",
    ),
  ).toBe(true);
  response.resolve(Response.json({ error: "Unavailable" }, { status: 500 }));
  await expect(
    screen.findAllByText("Couldn't load the inbox totals."),
  ).resolves.toHaveLength(4);
  expect(
    [...container.querySelectorAll('[data-slot="metric-card"]')].every(
      (card) => card.getAttribute("data-state") === "unavailable",
    ),
  ).toBe(true);
  fetchSupport.mockImplementation(async (path) =>
    isUnassignedRead(path)
      ? unassignedAnswer(path, [])
      : Response.json({ conversations: [] }),
  );
  await act(async () => {
    await client.invalidateQueries({ queryKey: keys.root });
  });
  await expect(screen.findByText("Inbox average")).resolves.toBeTruthy();
  expect(
    [...container.querySelectorAll('[data-slot="metric-card"]')].every(
      (card) => card.getAttribute("data-state") === "ready",
    ),
  ).toBe(true);
});

test.each([
  ["a 500", () => Response.json({ error: "Unavailable" }, { status: 500 })],
  ["a dropped connection", () => Promise.reject(new TypeError("Failed"))],
  ["an unreadable answer", () => new Response("<html></html>")],
])(
  "keeps the loaded totals beside Retry through %s, then drops them on a 403",
  async (_, fail) => {
    const { client, wrapper, fetchSupport } = supportQueries(getQueryClient());

    const loaded = () =>
      Response.json({ conversations: [supportConversation] });

    let list: () => Response | Promise<Response> = loaded;

    fetchSupport.mockImplementation(async (path) =>
      isUnassignedRead(path)
        ? unassignedAnswer(path, [supportConversation])
        : await list(),
    );
    const { container } = render(<StatsStrip />, { wrapper });

    const states = () => cardStates(container);

    const reload = async () =>
      await act(async () => {
        await client.invalidateQueries({ queryKey: keys.conversations });
      });

    await waitFor(() =>
      expect(states()).toEqual(["ready", "ready", "ready", "ready"]),
    );

    const totals = screen.getByRole("region", {
      name: "Inbox summary",
    }).textContent;

    list = fail;
    await reload();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("may be out of date");
    expect(states()).toEqual(["ready", "ready", "ready", "ready"]);
    expect(
      screen.getByRole("region", { name: "Inbox summary" }).textContent,
    ).toBe(totals);

    list = loaded;
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    list = () => Response.json({ error: "Denied" }, { status: 403 });
    await reload();
    await waitFor(() =>
      expect(states()).toEqual([
        "unavailable",
        "unavailable",
        "unavailable",
        "unavailable",
      ]),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

const unavailable = () =>
  Response.json({ error: "Unavailable" }, { status: 503 });

test.each([
  ["the shared list", false, ["unavailable", "ready", "unavailable"]],
  ["the Unassigned total", true, ["ready", "unavailable", "ready"]],
])(
  "keeps the cards that did load when %s cannot load",
  async (_, unassignedFails, states) => {
    const { wrapper, fetchSupport } = supportQueries();

    fetchSupport.mockImplementation(async (path) => {
      if (isUnassignedRead(path)) {
        return unassignedFails
          ? unavailable()
          : unassignedAnswer(path, [supportConversation]);
      }

      return unassignedFails
        ? Response.json({ conversations: [supportConversation] })
        : unavailable();
    });
    const { container } = render(<StatsStrip />, { wrapper });

    await waitFor(() =>
      expect(cardStates(container).slice(0, 3)).toEqual(states),
    );
    expect(
      Array.from(
        container.querySelectorAll('[data-state="unavailable"]'),
        (card) => /\d/.test(card.textContent),
      ),
    ).not.toContain(true);
  },
);

test("counts snoozed and older conversations that nobody has, and takes the last total for what it is when a refresh fails", async () => {
  const { client, wrapper, fetchSupport } = supportQueries();
  let fails = false;

  fetchSupport.mockImplementation(async (path) => {
    if (!isUnassignedRead(path)) {
      return Response.json({ conversations: [supportConversation] });
    }

    return fails
      ? unavailable()
      : unassignedAnswer(path, [
          supportConversation,
          { ...supportConversation, id: "later", status: "snoozed" },
          {
            ...supportConversation,
            id: "old",
            updatedAt: "2020-01-05T09:00:00.000Z",
          },
          { ...supportConversation, id: "done", status: "resolved" },
        ]);
  });
  render(<StatsStrip />, { wrapper });

  const card = screen
    .getByText("Unassigned")
    .closest<HTMLElement>('[data-slot="metric-card"]');

  assert.isNotNull(card);
  await expect(within(card).findByText("3")).resolves.toBeTruthy();
  expect(within(card).getByText("Unfinished, no agent")).toBeTruthy();

  fails = true;
  await act(() => client.invalidateQueries({ queryKey: keys.root }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("may be out of date");
  expect(within(card).getByText("3")).toBeTruthy();

  fails = false;
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
