// @vitest-environment jsdom

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { InboxCoverPanel } from "../../../../../../../apps/admin/features/support-hub/components/settings/inbox/InboxCoverPanel";
import {
  pendingSupportResponse,
  supportQueries,
  supportWriteBody,
} from "../support-fixture";

afterEach(cleanup);

const ana = {
  id: "ana",
  name: "Ana",
  email: "ana@example.test",
  isAgent: true,
};

const benRow = {
  id: "ben",
  name: "Ben",
  email: "ben@example.test",
  isAgent: true,
};

const nameless = {
  id: "cy",
  name: null,
  email: "cy@example.test",
  isAgent: true,
};

const dee = { id: "dee", name: "Dee", email: null, isAgent: false };

const cover = (
  people: { id: string; name: string | null }[],
  staff: SupportCover["staff"] = [ana, benRow, nameless, dee],
): SupportCover => ({
  inboxes: [
    {
      id: "help",
      name: "Help",
      people: people.map(({ id, name }) => ({ id, name })),
    },
  ],
  agents: [],
  staff,
});

const READ = "/api/admin/support/inboxes/cover";
const SAVE = "/api/admin/support/inboxes/help/cover";

const sentCover = z.strictObject({
  requestId: z.uuid(),
  userIds: z.array(z.string()),
  expectedUserIds: z.array(z.string()),
});

function open(
  stored: SupportCover,
  save: () => Promise<Response> = async () => {
    throw new Error("Unexpected save");
  },
) {
  const sent: Omit<z.output<typeof sentCover>, "requestId">[] = [];
  const requests: string[] = [];
  const desk = { stored, sent, requests, isDown: false };
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path, init) => {
    if (path === SAVE && init.method === "PATCH") {
      const { requestId, ...people } = sentCover.parse(supportWriteBody(init));
      desk.sent.push(people);
      desk.requests.push(requestId);

      return await save();
    }

    if (path === READ) {
      return desk.isDown
        ? Response.json({ error: "Unavailable" }, { status: 500 })
        : Response.json(desk.stored);
    }

    throw new Error(`Unexpected request: ${path}`);
  });
  render(<InboxCoverPanel />, { wrapper: staffWrapper });

  return desk;
}

const refused = (error: string, code: string) =>
  Response.json(
    { error, code },
    { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
  );

const box = (name: string) => screen.findByRole("checkbox", { name });
const press = (name: string) => screen.getByRole("button", { name }).click();

const checked = async (name: string) =>
  (await box(name)).getAttribute("aria-checked");

const shown = (since: number) =>
  toast
    .getHistory()
    .slice(since)
    .map((entry) => ("title" in entry ? entry.title : null));

test("lets an administrator choose who covers an inbox, and says what is saved", async () => {
  const after = cover([ana, benRow]);
  const desk = open(cover([ana]), async () => Response.json(after));
  await expect(
    screen.findByRole("group", { name: "Who covers the Help inbox" }),
  ).resolves.toBeTruthy();
  await expect(checked("Ana")).resolves.toBe("true");
  await expect(checked("Ben")).resolves.toBe("false");
  expect(screen.getByRole("status").textContent).toBe("Saved");

  const since = toast.getHistory().length;
  fireEvent.click(await box("Ben"));
  expect(screen.getByRole("status").textContent).toBe(
    "You have unsaved changes.",
  );
  desk.stored = after;
  press("Save changes");

  await waitFor(() =>
    expect(shown(since)).toStrictEqual(["Saved who covers the Help inbox."]),
  );
  expect(desk.sent).toStrictEqual([
    { userIds: ["ana", "ben"], expectedUserIds: ["ana"] },
  ]);
  expect(screen.queryByRole("checkbox", { name: "Dee" })).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Saved"),
  );
});

test("does not send an inbox that would have nobody, and ties the reason to the list", async () => {
  const desk = open(cover([ana]));
  fireEvent.click(await box("Ana"));
  press("Save changes");

  const reason = await screen.findByRole("alert");
  expect(reason.textContent).toBe("Choose at least one person.");
  expect(
    screen
      .getByRole("group", { name: "Who covers the Help inbox" })
      .getAttribute("aria-describedby"),
  ).toBe(reason.id);
  expect(desk.sent).toStrictEqual([]);

  press("Discard");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  await expect(checked("Ana")).resolves.toBe("true");
});

test("says what is stored now when another administrator was first, and keeps the choice", async () => {
  const refusal =
    "Somebody else changed who covers this inbox. Look at it again, then save.";

  const desk = open(cover([ana]), async () =>
    refused(refusal, "cover_changed"),
  );

  fireEvent.click(await box("Ben"));
  desk.stored = cover([nameless]);

  const since = toast.getHistory().length;
  press("Save changes");

  await waitFor(() => expect(shown(since)).toStrictEqual([refusal]));
  await expect(
    screen.findByText(
      "Somebody else changed this list. Stored now: Name not set. Your choice isn’t saved yet.",
    ),
  ).resolves.toBeTruthy();
  await expect(checked("Ana")).resolves.toBe("true");
  await expect(checked("Ben")).resolves.toBe("true");
  await expect(checked("Name not set")).resolves.toBe("false");

  press("Save changes");
  await waitFor(() => expect(desk.sent).toHaveLength(2));
  expect(desk.sent[1]).toStrictEqual({
    userIds: ["ana", "ben"],
    expectedUserIds: ["cy"],
  });
  expect(new Set(desk.requests).size).toBe(2);

  press("Discard");
  await expect(checked("Ana")).resolves.toBe("false");
  await expect(checked("Name not set")).resolves.toBe("true");
});

test("drops a person who left from the choice, so the next save can work", async () => {
  const desk = open(cover([ana]), async () =>
    refused("One of these people left.", "cover_unavailable"),
  );

  fireEvent.click(await box("Ben"));
  desk.stored = cover([ana], [ana, nameless]);
  press("Save changes");

  await waitFor(() =>
    expect(screen.queryByRole("checkbox", { name: "Ben" })).toBeNull(),
  );
  fireEvent.click(await box("Name not set"));
  press("Save changes");
  await waitFor(() => expect(desk.sent).toHaveLength(2));
  expect(desk.sent[1]).toStrictEqual({
    userIds: ["ana", "cy"],
    expectedUserIds: ["ana"],
  });
});

test("keeps the choice and sends once while a save is on its way", async () => {
  const answer = pendingSupportResponse();
  const desk = open(cover([]), async () => await answer.promise);
  const ben = await box("Ben");
  expect(screen.getByRole("status").textContent).toBe("Nobody is chosen yet.");
  fireEvent.click(ben);
  press("Save changes");
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Saving…"),
  );
  press("Save changes");
  fireEvent.click(await box("Ana"));
  await expect(checked("Ana")).resolves.toBe("false");
  await expect(checked("Ben")).resolves.toBe("true");
  answer.resolve(Response.json({ error: "Unavailable" }, { status: 500 }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe(
      "You have unsaved changes.",
    ),
  );
  expect(desk.sent).toHaveLength(1);
  await expect(checked("Ben")).resolves.toBe("true");
});

test("names the people to everybody else, without the staff list or a way to change it", async () => {
  open(cover([ana, nameless], null));
  await expect(screen.findByText("Ana, Name not set")).resolves.toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  expect(screen.queryByText("ana@example.test")).toBeNull();
});

test("tells everybody else who to ask while nobody covers the inbox", async () => {
  open(cover([], null));
  await expect(
    screen.findByText(
      "Nobody covers this inbox yet. Ask an administrator to choose someone.",
    ),
  ).resolves.toBeTruthy();
});

test("asks to read again after a save without an answer, and then shows what was stored", async () => {
  const desk = open(cover([ana]), async () => {
    desk.isDown = true;
    desk.stored = cover([ana, benRow]);
    throw new TypeError("The connection was lost");
  });

  fireEvent.click(await box("Ben"));
  press("Save changes");

  await expect(
    screen.findByText("Your change isn’t confirmed"),
  ).resolves.toBeTruthy();
  desk.isDown = false;
  press("Read again");
  await waitFor(() =>
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull(),
  );
  expect(screen.getByText("Saved")).toBeTruthy();
  await expect(checked("Ben")).resolves.toBe("true");
  expect(desk.sent).toHaveLength(1);
});

test("sends an administrator to the people who can answer while nobody is an agent", async () => {
  open(cover([], [dee]));

  const link = await screen.findByRole("link", {
    name: "Choose who can answer",
  });

  expect(link.getAttribute("href")).toBe("/support/settings/collaborators");
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
});
