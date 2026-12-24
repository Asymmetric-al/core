// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import ResourcePage from "../../../../../apps/admin/app/(app)/settings/resource-library/[resourceId]/page-client";
import ResourceLibraryPage from "../../../../../apps/admin/app/(app)/settings/resource-library/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { ShellNavigationProvider } from "../../../../../apps/admin/components/studio/shell-navigation-guard";

import type {
  ResourceDraft,
  ResourceStanding,
  StaffResourceAnswer,
  StaffResourcesAnswer,
} from "@asym/api/resource-library/answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const RESOURCE = "00000000-0000-4000-8000-00000000b0b1";
const ROUTE = "/api/admin/resource-library";

const NEW: ResourceStanding = {
  revision: 0,
  state: "unpublished",
  publishedAt: null,
  withdrawnAt: null,
  draftSavedAt: null,
  unpublishedChanges: false,
};

const SAVED: ResourceStanding = {
  ...NEW,
  revision: 1,
  draftSavedAt: "2026-12-24T00:59:00Z",
  unpublishedChanges: true,
};

const PUBLISHED: ResourceStanding = {
  ...SAVED,
  revision: 2,
  state: "published",
  publishedAt: "2026-12-24T01:00:00Z",
  unpublishedChanges: false,
};

const WITHDRAWN: ResourceStanding = {
  ...PUBLISHED,
  revision: 3,
  state: "withdrawn",
  publishedAt: null,
  withdrawnAt: "2026-12-24T02:00:00Z",
};

const DRAFT: ResourceDraft = {
  title: "Writing home",
  description: "For your first letter.",
  link: "https://help.example.org/letters",
  category: "Fundraising",
  language: "",
  format: "",
  size: "",
  audience: ["missionaries"],
};

const sentBody = z.looseObject({
  commandId: z.uuid(),
  action: z.string().optional(),
  expectedRevision: z.number().optional(),
  draft: z.unknown().optional(),
});

const stored: StaffResourceAnswer = { standing: NEW, draft: null };

interface Listed {
  answer: () => Response;
}

const listed: Listed = {
  answer: () => Response.json({ resources: [], total: 0, next: null }),
};

const sent: z.infer<typeof sentBody>[] = [];
const asked: string[] = [];
const write = vi.fn<() => Promise<Response>>();
const push = vi.fn<(href: string) => void>();
let client: QueryClient;

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push,
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "resource-library-test",
};

const applied =
  (standing: ResourceStanding, draft?: ResourceDraft, outcome = "applied") =>
  () =>
    Promise.resolve(Response.json({ outcome, standing, draft }));

const refused = (
  status: number,
  code: string,
  error = "Refused.",
  standing?: ResourceStanding,
) => Promise.resolve(Response.json({ code, error, standing }, { status }));

beforeEach(() => {
  stored.standing = NEW;
  stored.draft = null;
  listed.answer = () => Response.json({ resources: [], total: 0, next: null });
  sent.length = 0;
  asked.length = 0;
  write.mockReset();
  push.mockReset();
  client = new QueryClient();
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({
        user: { id: "staff", email: "staff@example.test" },
      });
    }

    asked.push(url);

    if (init?.method === "PUT" || init?.method === "POST") {
      sent.push(sentBody.parse(JSON.parse(z.string().parse(init.body))));

      return await write();
    }

    return url === `${ROUTE}/${RESOURCE}`
      ? Response.json(stored)
      : listed.answer();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(
  page: React.ReactNode,
  query = "",
  capabilities = ["workspace_resources.manage"],
) {
  return render(
    <AppRouterContext value={router}>
      <PathnameContext value="/settings/resource-library">
        <PathParamsContext value={{ resourceId: RESOURCE }}>
          <SearchParamsContext value={new URLSearchParams(query)}>
            <QueryClientProvider client={client}>
              <MCProvider
                initialState={createMCBootstrapState({
                  userId: "staff",
                  tenantId: "11111111-1111-4111-8111-111111111111",
                  email: "staff@example.test",
                  role: "admin",
                  capabilities,
                })}
              >
                <ShellNavigationProvider>{page}</ShellNavigationProvider>
              </MCProvider>
            </QueryClientProvider>
          </SearchParamsContext>
        </PathParamsContext>
      </PathnameContext>
    </AppRouterContext>,
  );
}

type View = ReturnType<typeof show>;

const isDisabled = (button: HTMLElement) =>
  button.getAttribute("aria-disabled") === "true" ||
  button.hasAttribute("disabled");

const button = (view: View, name: string) => view.getByRole("button", { name });

const press = (view: View, name: string) => fireEvent.click(button(view, name));

const type = (view: View, label: string, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

async function edit(standing: ResourceStanding, draft = DRAFT) {
  stored.standing = standing;
  stored.draft = draft;
  const view = show(<ResourcePage />);
  await view.findByDisplayValue(draft.title);

  return view;
}

const confirmBoth = (view: View) => {
  fireEvent.click(view.getByRole("checkbox", { name: /I opened this link/ }));
  fireEvent.click(
    view.getByRole("checkbox", { name: /Our organization may share/ }),
  );
};

describe("AL-2145: writing and publishing a resource", () => {
  it("starts empty, offered to nobody, with nothing to publish", async () => {
    const view = show(<ResourcePage />);
    await expect(view.findByLabelText("Title")).resolves.toHaveProperty(
      "value",
      "",
    );
    expect(view.getByText("Not published")).toBeTruthy();
    expect(
      view
        .getByRole("checkbox", { name: "Missionaries" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(isDisabled(button(view, "Publish"))).toBe(true);
    expect(view.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });

  it("saves, shows the address as it was kept, and publishes only after both statements (AC28-C39-02, AC28-C39-06)", async () => {
    const view = show(<ResourcePage />);
    await view.findByLabelText("Title");
    type(view, "Title", DRAFT.title);
    type(view, "Description", DRAFT.description);
    type(view, "Web address", "https://HELP.example.org/letters");
    type(view, "Category (optional)", DRAFT.category);
    fireEvent.click(view.getByRole("checkbox", { name: "Missionaries" }));
    expect(view.queryByText("Before you publish")).toBeNull();
    write.mockImplementationOnce(applied(SAVED, DRAFT));
    press(view, "Save draft");
    await view.findByText("Draft saved.");
    expect(view.getByLabelText("Web address")).toHaveProperty(
      "value",
      DRAFT.link,
    );
    expect(isDisabled(button(view, "Save draft"))).toBe(true);
    expect(isDisabled(button(view, "Publish"))).toBe(true);
    expect(
      view.getByText("Confirm both statements before you publish."),
    ).toBeTruthy();
    confirmBoth(view);
    write.mockImplementationOnce(applied(PUBLISHED));
    press(view, "Publish");
    await view.findByText("Published. Missionaries can find it now.");
    expect(sent.map(({ commandId: _id, ...body }) => body)).toEqual([
      {
        draft: { ...DRAFT, link: "https://HELP.example.org/letters" },
        expectedRevision: 0,
      },
      {
        action: "publish",
        expectedRevision: 1,
        accessibleConfirmed: true,
        sharingConfirmed: true,
      },
    ]);
  });

  it("asks for both statements again when the text changed after they were given", async () => {
    const view = await edit(SAVED);
    confirmBoth(view);
    expect(isDisabled(button(view, "Publish"))).toBe(false);
    type(view, "Title", "Writing home again");
    write.mockImplementationOnce(
      applied(
        { ...SAVED, revision: 2 },
        { ...DRAFT, title: "Writing home again" },
      ),
    );
    press(view, "Save draft");
    await view.findByText("Draft saved.");
    expect(isDisabled(button(view, "Publish"))).toBe(true);
    expect(
      view
        .getByRole("checkbox", { name: /I opened this link/ })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it.each([
    ["a title", { title: " " }, "Add a title before you publish."],
    [
      "a description",
      { description: "" },
      "Add a description before you publish.",
    ],
    ["an address", { link: "" }, "Add a web address before you publish."],
    [
      "an audience",
      { audience: [] },
      "Choose who can see it before you publish.",
    ],
  ])("does not publish without %s", async (_, without, reason) => {
    stored.standing = SAVED;
    stored.draft = { ...DRAFT, ...without };
    const view = show(<ResourcePage />);
    await expect(view.findByText(reason)).resolves.toBeTruthy();
    expect(isDisabled(button(view, "Publish"))).toBe(true);
    expect(view.queryByText("Before you publish")).toBeNull();
  });

  it("puts a refused address beside its field, until it is changed", async () => {
    const view = await edit(SAVED);
    type(view, "Web address", "http://help.example.org/");
    write.mockReturnValueOnce(
      refused(400, "link_not_allowed", "This web address can’t be used."),
    );
    press(view, "Save draft");
    await view.findByText("The draft wasn’t saved");
    const field = view.getByLabelText("Web address");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    type(view, "Web address", "https://help.example.org/");
    expect(field.getAttribute("aria-invalid")).toBe("false");
  });

  it("shows the preview as a missionary will read it, with a link to check", async () => {
    const view = await edit(SAVED);
    fireEvent.click(view.getByRole("tab", { name: "Preview" }));
    const link = await view.findByRole("link", { name: /Open resource/ });
    expect(link.getAttribute("href")).toBe(DRAFT.link);
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(view.getByText("Opens help.example.org in a new tab.")).toBeTruthy();
  });

  it.each([
    "data:text/html,hello",
    "https://localhost/reset",
    "https://help.example.org:8443/",
    "https://somebody@help.example.org/",
    "https://help.example.org/another-letter",
  ])(
    "offers no link in the preview for %s until it is saved",
    async (address) => {
      const view = await edit(SAVED);
      type(view, "Web address", address);
      fireEvent.click(view.getByRole("tab", { name: "Preview" }));
      const preview = await view.findByRole("region", { name: "Preview" });
      expect(within(preview).queryByRole("link")).toBeNull();
      expect(
        within(preview).getByText(
          /Save the draft to check where its link goes/,
        ),
      ).toBeTruthy();
    },
  );

  it("says nothing about a link in the preview while there is none", async () => {
    const view = await edit(SAVED);
    type(view, "Web address", "");
    fireEvent.click(view.getByRole("tab", { name: "Preview" }));
    const preview = await view.findByRole("region", { name: "Preview" });
    expect(within(preview).getByText("This is how it will read.")).toBeTruthy();
  });
});

describe("AL-2145: withdrawing and working at the same time", () => {
  it("withdraws, and says what Core cannot take back (AC28-C40-06)", async () => {
    const view = await edit(PUBLISHED);
    expect(
      view.getByText(
        /Core can’t remove the page from the other site or take back an address somebody already has/,
      ),
    ).toBeTruthy();
    write.mockImplementationOnce(applied(WITHDRAWN));
    press(view, "Withdraw");
    await view.findByText("Withdrawn. Missionaries no longer see it.");
    expect(sent[0]).toEqual({
      action: "withdraw",
      commandId: sent[0]?.commandId,
    });
    expect(isDisabled(button(view, "Withdraw"))).toBe(true);
    expect(view.getByLabelText("Title")).toHaveProperty("value", DRAFT.title);
    expect(button(view, "Publish again")).toBeTruthy();
  });

  it("keeps what was typed when a colleague withdrew first, and publishes nothing over it (AC28-C40-01)", async () => {
    const view = await edit({ ...PUBLISHED, unpublishedChanges: true });
    confirmBoth(view);
    write.mockReturnValueOnce(refused(409, "stale", "It changed.", WITHDRAWN));
    press(view, "Publish changes");
    await view.findByText("The resource was changed somewhere else");
    expect(view.getByText("Withdrawn")).toBeTruthy();
    expect(isDisabled(button(view, "Publish again"))).toBe(true);
    stored.standing = WITHDRAWN;
    press(view, "Load the newer version");
    await waitFor(() =>
      expect(
        view.queryByText("The resource was changed somewhere else"),
      ).toBeNull(),
    );
  });

  it("repeats an unanswered change under the same command, so it cannot happen twice", async () => {
    const view = await edit(PUBLISHED);
    write.mockReturnValueOnce(refused(503, "unavailable"));
    press(view, "Withdraw");
    await view.findByText("The change isn’t confirmed");
    write.mockImplementationOnce(applied(WITHDRAWN, undefined, "exact_replay"));
    press(view, "Withdraw");
    await view.findByText(/Your earlier change went through/);
    expect(sent[1]?.commandId).toBe(sent[0]?.commandId);
  });
});

describe("AL-2145: the curator's list", () => {
  const FOUND: StaffResourcesAnswer = {
    resources: [
      { id: RESOURCE, title: DRAFT.title, standing: PUBLISHED },
      {
        id: "00000000-0000-4000-8000-00000000b0b2",
        title: "",
        standing: SAVED,
      },
    ],
    total: 30,
    next: "bmV4dA",
  };

  it("lists each resource with where it stands, and keeps search and page in the address", async () => {
    listed.answer = () => Response.json(FOUND);
    const view = show(<ResourceLibraryPage />, "q=home");
    const link = await view.findByRole("link", { name: /Writing home/ });
    expect(link.getAttribute("href")).toBe(
      `/settings/resource-library/${RESOURCE}`,
    );
    expect(link.textContent).toContain("Published");
    expect(
      view.getByRole("link", { name: /No title yet/ }).textContent,
    ).toContain("Not published");
    expect(asked).toContain(`${ROUTE}?q=home`);
    expect(
      view.getByRole("link", { name: "Next page" }).getAttribute("href"),
    ).toBe("/settings/resource-library?q=home&after=bmV4dA");
    fireEvent.change(view.getByRole("searchbox"), {
      target: { value: "tax" },
    });
    fireEvent.submit(view.getByRole("search"));
    expect(push).toHaveBeenCalledWith("/settings/resource-library?q=tax");
  });

  it("starts a new resource at its own address", async () => {
    const view = show(<ResourceLibraryPage />);
    await view.findByText("No resources yet");
    press(view, "Add resource");
    expect(push.mock.calls[0]?.[0]).toMatch(
      /^\/settings\/resource-library\/[0-9a-f-]{36}$/u,
    );
    expect(sent).toHaveLength(0);
  });

  it("tells a failed read from an empty library, and tries again", async () => {
    listed.answer = () => Response.json({ error: "No." }, { status: 503 });
    const view = show(<ResourceLibraryPage />);
    const again = await view.findByRole("button", { name: "Try again" });
    expect(view.queryByText("No resources yet")).toBeNull();
    listed.answer = () => Response.json(FOUND);
    fireEvent.click(again);
    await expect(
      view.findByRole("link", { name: /Writing home/ }),
    ).resolves.toBeTruthy();
  });

  it.each([
    ["the list", <ResourceLibraryPage key="list" />],
    ["a resource", <ResourcePage key="one" />],
  ])("shows no part of %s to staff without the right", (_, page) => {
    const view = show(page, "", []);
    expect(view.getByText("No access to the resource library")).toBeTruthy();
    expect(asked).toHaveLength(0);
  });
});
