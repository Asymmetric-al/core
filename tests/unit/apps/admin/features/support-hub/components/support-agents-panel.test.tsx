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

import { SupportAgentsPanel } from "../../../../../../../apps/admin/features/support-hub/components/settings/collaborators/SupportAgentsPanel";
import {
  pendingSupportResponse,
  supportQueries,
  supportWriteBody,
} from "../support-fixture";

afterEach(cleanup);

const READ = "/api/admin/support/inboxes/cover";
const SAVE = "/api/admin/support/agents";

const cover = (isAgent: boolean): SupportCover => ({
  inboxes: [],
  agents: [],
  staff: [
    { id: "ana", name: "Ana", email: "ana@example.test", isAgent },
    { id: "len", name: "Friend L", email: null, isAgent: false },
  ],
});

const sentAgent = z.strictObject({
  requestId: z.uuid(),
  userId: z.string(),
  isAgent: z.boolean(),
});

function open(
  stored: SupportCover,
  save: () => Promise<Response> = async () => {
    throw new Error("Unexpected save");
  },
) {
  const sent: Omit<z.output<typeof sentAgent>, "requestId">[] = [];
  const desk = { stored, sent, isDown: false };
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path, init) => {
    if (path === SAVE && init.method === "PATCH") {
      const { userId, isAgent } = sentAgent.parse(supportWriteBody(init));
      desk.sent.push({ userId, isAgent });

      return await save();
    }

    if (path === READ) {
      return desk.isDown
        ? Response.json({ error: "Unavailable" }, { status: 500 })
        : Response.json(desk.stored);
    }

    throw new Error(`Unexpected request: ${path}`);
  });
  render(<SupportAgentsPanel />, { wrapper: staffWrapper });

  return desk;
}

const control = (name: string) => screen.findByRole("switch", { name });

const isOn = async (name: string) =>
  (await control(name)).getAttribute("aria-checked");

const shown = (since: number) =>
  toast
    .getHistory()
    .slice(since)
    .map((entry) => ("title" in entry ? entry.title : null));

test("lets an administrator make one person a support agent, once, and says so", async () => {
  const answer = pendingSupportResponse();
  const desk = open(cover(false), async () => await answer.promise);
  const since = toast.getHistory().length;
  await expect(isOn("Ana")).resolves.toBe("false");
  expect(screen.getByText("ana@example.test")).toBeTruthy();

  fireEvent.click(await control("Ana"));
  await waitFor(async () => {
    await expect(isOn("Ana")).resolves.toBe("true");
  });
  fireEvent.click(await control("Ana"));
  desk.stored = cover(true);
  answer.resolve(Response.json(desk.stored));

  await waitFor(() =>
    expect(shown(since)).toStrictEqual(["Ana is a support agent now."]),
  );
  await expect(isOn("Ana")).resolves.toBe("true");
  await expect(isOn("Friend L")).resolves.toBe("false");
  expect(desk.sent).toStrictEqual([{ userId: "ana", isAgent: true }]);
});

test("says why somebody can't become a support agent, and leaves them as they were", async () => {
  const refusal = "This person has no name or no email address to show.";

  const desk = open(cover(false), async () =>
    Response.json(
      { error: refusal, code: "agent_incomplete" },
      { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
    ),
  );

  const since = toast.getHistory().length;
  fireEvent.click(await control("Friend L"));

  await waitFor(() => expect(shown(since)).toStrictEqual([refusal]));
  await expect(isOn("Friend L")).resolves.toBe("false");
  expect(desk.sent).toStrictEqual([{ userId: "len", isAgent: true }]);
});

test("asks to read again after a change without an answer, next to the person it was about", async () => {
  const desk = open(cover(true), async () => {
    desk.isDown = true;
    desk.stored = cover(false);
    throw new TypeError("The connection was lost");
  });

  fireEvent.click(await control("Ana"));
  await expect(
    screen.findByText("Your change isn’t confirmed"),
  ).resolves.toBeTruthy();

  desk.isDown = false;
  fireEvent.click(screen.getByRole("button", { name: "Read again" }));
  await waitFor(() =>
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull(),
  );
  await expect(isOn("Ana")).resolves.toBe("false");
});

test("shows nothing to anybody but an administrator", async () => {
  open({ ...cover(true), staff: null });
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Who can answer" })).toBeNull(),
  );
  expect(screen.queryByRole("switch")).toBeNull();
});
