// @vitest-environment jsdom
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetSupportWrites } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import { focusManager } from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ask,
  base,
  desk,
  destination,
  DRAFT,
  gone,
  keptInBrowser,
  message,
  mount,
  other,
  SECRET,
  send,
} from "../conversation-transfer-fixture";
import { pendingSupportResponse } from "../support-fixture";

beforeEach(() => {
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });

  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => document.createElement("span").getClientRects(),
  });
});

afterEach(() => {
  cleanup();
  forgetSupportWrites();
  toast.dismiss();
  focusManager.setFocused(undefined);
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  vi.restoreAllMocks();
});

describe("a private reply in a conversation that leaves Support", () => {
  it.each([
    ["Save draft", "PATCH"],
    ["Send reply", "POST"],
  ])(
    "forgets everything when a colleague transferred it before %s",
    async (action, refused) => {
      const { client, fetchSupport } = mount();
      const failed = vi.spyOn(toast, "error");
      act(() => {
        client.setQueryData(keys.agents, [message.author]);
      });
      fireEvent.click(screen.getByRole("button", { name: "Reply" }));
      await screen.findByText(DRAFT);
      fetchSupport.mockImplementation(async (path, { method }) => {
        if (path === `${base}/email-reply` && method === refused) {
          return Response.json(
            { error: "Not found." },
            { status: 404, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
          );
        }

        if (path === `${base}/email-reply` && method === "PATCH") {
          return Response.json({
            draft: { id: desk.draft.id, revision: 2, updatedAt: "now" },
            review: {
              ready: true,
              digest: "a".repeat(64),
              target: destination,
              html: "<p>As it will look</p>",
              hasFields: false,
              changed: false,
            },
          });
        }

        return path === "/api/admin/support/conversations"
          ? Response.json({ conversations: [other] })
          : gone();
      });
      fireEvent.click(await screen.findByRole("button", { name: action }));
      await screen.findByRole("heading", {
        name: "This conversation was transferred",
      });

      const kept = [
        document.body.textContent,
        keptInBrowser({ client }),
        JSON.stringify(
          client
            .getMutationCache()
            .getAll()
            .map(({ state }) => state),
        ),
      ].join("\n");

      expect(kept).not.toContain(SECRET);
      expect(kept).not.toContain(DRAFT);
      expect(kept).not.toContain(desk.target.to);
      expect(failed).not.toHaveBeenCalled();
    },
  );

  it("takes the private reply away without sending it once Support says the conversation left", async () => {
    const { client, fetchSupport } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await screen.findByText(DRAFT);

    fetchSupport.mockImplementation(async (path) => {
      if (path === `${base}/transfer`) {
        throw new TypeError("Failed to fetch");
      }

      return path === "/api/admin/support/conversations"
        ? Response.json({ conversations: [other] })
        : gone();
    });
    send(await ask());
    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });

    const kept = keptInBrowser({ client });

    expect(kept).not.toContain(DRAFT);
    expect(kept).not.toContain(desk.target.to);
    expect(document.body.textContent).not.toContain(DRAFT);
    expect(
      fetchSupport.mock.calls.filter(
        ([path, init]) =>
          path === `${base}/email-reply` && init?.method === "POST",
      ),
    ).toStrictEqual([]);
  });

  it("forgets the reply box also while it is being read again", async () => {
    const { client, fetchSupport } = mount();
    const late = pendingSupportResponse();
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await screen.findByText(DRAFT);

    fetchSupport.mockImplementation(async (path) => {
      if (path === "/api/admin/support/conversations") {
        return Response.json({ conversations: [other] });
      }

      return path === `${base}/email-reply` ? await late.promise : gone();
    });
    focusManager.setFocused(false);
    await act(async () => focusManager.setFocused(true));
    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });

    expect(fetchSupport.mock.calls.map(([path]) => path)).toContain(
      `${base}/email-reply`,
    );

    const kept = keptInBrowser({ client });

    expect(kept).not.toContain(DRAFT);
    expect(kept).not.toContain(desk.target.to);
  });
});

describe("leaving a conversation", () => {
  it.each(["inline", "sheet"] as const)(
    "keeps neither its messages nor the private reply in the browser (%s)",
    async (layout) => {
      const view = mount(layout);
      fireEvent.click(screen.getByRole("button", { name: "Reply" }));
      await screen.findByText(DRAFT);
      expect(keptInBrowser(view)).toContain(DRAFT);

      view.select(null);

      expect(keptInBrowser(view)).not.toContain(SECRET);
      expect(keptInBrowser(view)).not.toContain(DRAFT);
    },
  );
});
