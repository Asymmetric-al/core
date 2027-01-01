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

import { createSupportInboxSchema } from "../../../../../../../packages/api/src/admin/support-hub/schemas";
import { AddInboxPanel } from "../../../../../../../apps/admin/features/support-hub/components/settings/inbox/AddInboxPanel";
import { supportQueries, supportWriteBody } from "../support-fixture";

import type { z } from "zod";

afterEach(cleanup);

const ana = {
  id: "00000000-0000-4000-8000-0000000000a1",
  name: "Ana",
  email: "ana@example.test",
  isAgent: true,
};

const dee = { id: "dee", name: "Dee", email: null, isAgent: false };

const cover = (change: Partial<SupportCover> = {}): SupportCover => ({
  inboxes: [],
  agents: [],
  staff: [ana, dee],
  takesRequests: true,
  ...change,
});

function open(stored: SupportCover, answers: (() => Promise<Response>)[] = []) {
  const sent: z.output<typeof createSupportInboxSchema>[] = [];
  const desk = { stored, sent, reads: 0 };

  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path, init) => {
    if (path === "/api/admin/support/inboxes" && init.method === "POST") {
      desk.sent.push(createSupportInboxSchema.parse(supportWriteBody(init)));
      const answer = answers.shift();

      if (!answer) {
        throw new Error("Unexpected save");
      }

      return await answer();
    }

    if (path === "/api/admin/support/inboxes/cover") {
      desk.reads += 1;

      return Response.json(desk.stored);
    }

    throw new Error(`Unexpected request: ${path}`);
  });
  render(<AddInboxPanel />, { wrapper: staffWrapper });

  return desk;
}

const name = () =>
  screen.findByRole<HTMLInputElement>("textbox", { name: "Name" });

const add = () => screen.getByRole("button", { name: "Add inbox" }).click();

const shown = (since: number) =>
  toast
    .getHistory()
    .slice(since)
    .map((entry) => ("title" in entry ? entry.title : null));

test("adds an inbox with a name and the people who cover it", async () => {
  const after = cover({
    inboxes: [
      {
        id: "phone",
        name: "Phone calls",
        people: [{ id: ana.id, name: "Ana" }],
      },
    ],
  });

  const desk = open(cover(), [async () => Response.json(after)]);
  fireEvent.change(await name(), { target: { value: " Phone calls " } });
  expect(screen.queryByRole("checkbox", { name: "Dee" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Ana" }));

  const since = toast.getHistory().length;
  desk.stored = after;
  add();
  await waitFor(() =>
    expect(shown(since)).toStrictEqual(["The Phone calls inbox is added."]),
  );
  expect(desk.sent.map(({ requestId, ...inbox }) => inbox)).toStrictEqual([
    { name: "Phone calls", userIds: [ana.id] },
  ]);

  const input = await name();
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
  expect(screen.queryByText("Give the inbox a name.")).toBeNull();
});

test("adds nothing without a name, with a name that is too long, or without anybody", async () => {
  const desk = open(cover());
  const input = await name();
  add();

  expect(input.matches(":required")).toBe(true);
  const missing = await screen.findByText("Give the inbox a name.");
  expect(input.getAttribute("aria-describedby")).toContain(missing.id);
  expect(document.activeElement).toBe(input);
  expect(screen.getByText("Choose at least one person.")).toBeTruthy();

  fireEvent.change(input, { target: { value: "a".repeat(82) } });
  add();
  expect(
    screen.getByText("A name can have 80 characters. Remove 2."),
  ).toBeTruthy();

  fireEvent.change(input, { target: { value: "Phone" } });
  add();
  expect(screen.getByText("Choose at least one person.")).toBeTruthy();
  expect(desk.sent).toStrictEqual([]);
});

test("keeps the name and the people when another inbox has the name", async () => {
  const taken = "There is already an inbox with this name.";

  const desk = open(cover(), [
    async () =>
      Response.json(
        { error: taken, code: "inbox_name_taken" },
        { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
      ),
  ]);

  const input = await name();
  fireEvent.change(input, { target: { value: "Help" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Ana" }));

  const since = toast.getHistory().length;
  const { reads } = desk;
  add();
  await waitFor(() => expect(shown(since)).toStrictEqual([taken]));
  await waitFor(() => expect(desk.reads).toBeGreaterThan(reads));
  expect(input.value).toBe("Help");
  expect(
    screen.getByRole("checkbox", { name: "Ana" }).getAttribute("aria-checked"),
  ).toBe("true");
});

test("asks to read the inboxes again after a lost answer, before anything more is added", async () => {
  const desk = open(cover(), [
    async () => {
      throw new TypeError("The connection was lost");
    },
  ]);

  fireEvent.change(await name(), { target: { value: "Phone" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Ana" }));
  add();
  await expect(
    screen.findByText("Your change isn’t confirmed"),
  ).resolves.toBeTruthy();
  add();
  expect(desk.sent).toHaveLength(1);

  screen.getByRole("button", { name: "Read again" }).click();
  await waitFor(() =>
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull(),
  );
});

test("sends an administrator on to choose who can answer while nobody can", async () => {
  open(cover({ staff: [dee] }));

  const link = await screen.findByRole("link", {
    name: "Choose who can answer",
  });

  expect(link.getAttribute("href")).toBe("/support/settings/collaborators");
  expect(
    screen.getByText(
      "Only a support agent can cover an inbox, and nobody is one yet.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test.each([
  ["it isn't turned on", cover({ takesRequests: false })],
  ["they are no administrator", cover({ staff: null })],
])("isn't there for somebody while %s", async (_reason, stored) => {
  const desk = open(stored);
  await waitFor(() => expect(desk.reads).toBe(1));
  expect(screen.queryByText("Add an inbox")).toBeNull();
});
