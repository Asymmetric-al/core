// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MovePageDialog } from "../../../../apps/admin/src/cms-ui/web-studio/pages/list/MovePageDialog";
import { WebStudioDocument } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document";
import {
  loadedSaveKey,
  readLoadedSave,
  useStaleDocument,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save";
import { WEB_STUDIO_LOADED_AT_HEADER } from "../../../../apps/admin/src/cms/stale-document";

import type { ReactNode } from "react";

const PAGE_ID = "11111111-1111-4111-8111-111111111111";

function StaleBannerProbe() {
  const stale = useStaleDocument();

  return <p data-testid="stale-state">{stale ? stale.savedAt : "none"}</p>;
}

function renderStudio(fetchMock: typeof fetch, children: ReactNode) {
  vi.stubGlobal("fetch", fetchMock);

  window.history.replaceState({}, "", "/web-studio/collections/pages");

  render(
    <WebStudioDocument
      scope={{
        userId: "00000000-0000-4000-8000-0000000000c1",
        tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        assignmentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        addressPrefix: "",
      }}
      organization={{
        name: "Alpha Mission",
        canSwitch: false,
        missionControlHref: "/",
      }}
    >
      {children}
    </WebStudioDocument>,
  );
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, Symbol.for("asym.webStudio.documentFetch"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("web-studio-document-save move path", () => {
  it("does not record a stale editor conflict when a move PATCH on an unopened page returns 409 stale", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json(
        {
          errors: [
            {
              message: "Saved somewhere else",
              data: {
                code: "stale_document",
                collection: "pages",
                id: PAGE_ID,
                loadedAt: "2026-12-01T08:00:00.000Z",
                savedAt: "2026-12-01T09:00:00.000Z",
              },
            },
          ],
        },
        { status: 409 },
      ),
    );

    renderStudio(fetchMock, <StaleBannerProbe />);

    const response = await fetch(
      `/web-studio/api/pages/${PAGE_ID}?draft=true&depth=0`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          [WEB_STUDIO_LOADED_AT_HEADER]: "2026-12-01T08:00:00.000Z",
        },
        body: JSON.stringify({ parentPage: null }),
      },
    );

    expect(response.status).toBe(409);
    expect(readLoadedSave(loadedSaveKey("pages", PAGE_ID))).toBeNull();
    expect(screen.getByTestId("stale-state").textContent).toBe("none");
  });
});

const draft = {
  id: PAGE_ID,
  parentPage: "11111111-1111-4111-8111-222222222222",
  title: "Team",
  family: "standard",
  slug: "team",
  updatedAt: "2026-12-01T08:00:00.000Z",
};

const moved = {
  ...draft,
  parentPage: null,
  updatedAt: "2026-12-01T09:00:00.000Z",
};

type RefusedMove = {
  message: string;
  data?: Record<"code" | "collection" | "id" | "loadedAt" | "savedAt", string>;
};

async function moveToTopLevel(fetchMock: typeof fetch) {
  const onMoved = vi.fn<() => void>();

  renderStudio(
    fetchMock,
    <MovePageDialog
      open
      apiRoute="/web-studio/api"
      page={draft}
      pages={[draft]}
      onMoved={onMoved}
      onReloadList={vi.fn<() => void>()}
      onClose={vi.fn<() => void>()}
    />,
  );
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: /New parent page/ }));
  fireEvent.click(screen.getByRole("option", { name: /Top level/ }));
  const submit = dialog.getByRole("button", { name: "Move page" });
  fireEvent.click(submit);
  await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));

  return { dialog, onMoved, submit };
}

describe("page moves through the Studio save wrapper", () => {
  it.each(["lost", "truncated"])(
    "confirms a %s move reply through the Studio save wrapper",
    async (failure) => {
      const methods: string[] = [];

      const network = vi.fn<typeof fetch>(async (input, options) => {
        const method =
          input instanceof Request ? input.method : options?.method;

        methods.push(method ?? "GET");

        if (method === "PATCH") {
          if (failure === "lost") {
            throw new TypeError("reply lost");
          }

          return new Response('{"doc":');
        }

        return Response.json(moved);
      });

      const { onMoved } = await moveToTopLevel(network);

      expect(methods).toEqual(["PATCH", "GET"]);
      expect(onMoved.mock.calls).toMatchObject([
        [{ page: moved, parentPage: null }],
      ]);
    },
  );

  it("checks an unanswered move again before a second press can write", async () => {
    const network = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("lost"))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(Response.json(moved));

    const { dialog, onMoved, submit } = await moveToTopLevel(network);

    expect(dialog.getByRole("alert")).toBeTruthy();
    expect(onMoved).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await waitFor(() => expect(onMoved).toHaveBeenCalledOnce());
    expect(
      network.mock.calls.map(([input, init]) =>
        input instanceof Request ? input.method : init?.method,
      ),
    ).toEqual(["PATCH", "GET", "GET"]);
  });

  const refused = (status: number, error: RefusedMove) =>
    vi.fn<typeof fetch>(async () =>
      Response.json({ errors: [error] }, { status }),
    );

  const conflict = (code: "editing_moved" | "stale_document") => ({
    message: "The server's own words",
    data: {
      code,
      collection: "pages",
      id: PAGE_ID,
      loadedAt: draft.updatedAt,
      savedAt: draft.updatedAt,
    },
  });

  it.each([
    [
      "I edit the page somewhere else",
      409,
      conflict("editing_moved"),
      "You have this page open for editing somewhere else. Save and close it there, or open the page and take over editing.",
    ],
    [
      "another person edits the page",
      423,
      {
        message: `Document with ID ${PAGE_ID} is currently locked by another user and cannot be updated.`,
      },
      "Someone else is editing this page. Wait until they finish, then try again.",
    ],
  ])(
    "says what to do when %s, without asking for a list reload",
    async (_when, status, error, sentence) => {
      const { dialog, onMoved } = await moveToTopLevel(refused(status, error));
      expect(dialog.getByRole("alert").textContent).toBe(sentence);
      expect(dialog.queryByRole("button", { name: "Reload list" })).toBeNull();
      expect(onMoved).not.toHaveBeenCalled();
    },
  );

  const SAVED_SINCE =
    "This page was saved since you opened the list. Reload the list and try again.";

  it("names nobody when the page was saved after the list was opened", async () => {
    const { dialog } = await moveToTopLevel(
      refused(409, conflict("stale_document")),
    );

    expect(dialog.getByRole("alert").textContent).toContain(SAVED_SINCE);
    expect(dialog.getByRole("button", { name: "Reload list" })).toBeTruthy();
  });

  it("names nobody when a lost move turns out to be stale", async () => {
    const network = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("lost"))
      .mockResolvedValueOnce(
        Response.json({ ...draft, updatedAt: moved.updatedAt }),
      );

    const { dialog } = await moveToTopLevel(network);
    expect(dialog.getByRole("alert").textContent).toContain(SAVED_SINCE);
    expect(dialog.getByRole("button", { name: "Reload list" })).toBeTruthy();
  });

  it("keeps the lock-wait refusal visible when the original draft is unchanged", async () => {
    const message =
      "Somebody else is changing the page structure. Your text is still here. Try again.";

    const network = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ errors: [{ message }] }, { status: 503 }),
      )
      .mockResolvedValueOnce(Response.json(draft));

    const { dialog, onMoved } = await moveToTopLevel(network);

    expect(dialog.getByText(message)).toBeTruthy();
    expect(onMoved).not.toHaveBeenCalled();
  });
});
