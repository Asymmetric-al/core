// @vitest-environment jsdom
import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { mount, stubServer } from "./review-queue-fixture";

describe("a withdrawal being typed when the first session answer comes late (FR-172)", () => {
  async function typeThenAnswer(give: () => Promise<Response>) {
    const { fetcher } = stubServer();
    const late = Promise.withResolvers<typeof give>();

    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/auth/session") {
        const answer = await late.promise;

        return await answer();
      }

      return await fetcher(url, init);
    });

    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Withdraw Term two begins" }),
    );

    const reason = within(await screen.findByRole("dialog")).getByRole(
      "textbox",
      { name: "Reason" },
    );

    fireEvent.change(reason, { target: { value: "Shared a location" } });
    const reads = fetcher.mock.calls.length;

    await act(async () => {
      late.resolve(give);
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    return { reason, readAgain: () => fetcher.mock.calls.length - reads };
  }

  it.each([
    [
      "names the same person",
      async () => Response.json({ user: { id: "user-a", email: null } }),
    ],
    ["is a 503", async () => Response.json({ user: null }, { status: 503 })],
    [
      "is lost with the connection",
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])(
    "keeps the dialog and its text, and reads nothing again, when the answer %s",
    async (_, give) => {
      const { reason, readAgain } = await typeThenAnswer(give);

      expect(reason.isConnected).toBe(true);
      expect(reason).toHaveProperty("value", "Shared a location");
      expect(readAgain()).toBe(0);
    },
  );

  it.each([
    ["names another person", { user: { id: "user-b", email: null } }, 200],
    ["says that nobody is signed in", { user: null }, 200],
    ["refuses the session", { user: null }, 401],
    ["forbids the session", { user: null }, 403],
  ])("drops both when the answer %s", async (_, body, status) => {
    const { reason } = await typeThenAnswer(async () =>
      Response.json(body, { status }),
    );

    expect(reason.isConnected).toBe(false);
    expect(screen.queryByDisplayValue("Shared a location")).toBeNull();
  });
});
