// @vitest-environment jsdom
import type { MCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import {
  createLocaleFormatters,
  LocaleFormatProvider,
  SERVER_FORMAT_ENVIRONMENT,
} from "@asym/lib/hooks/use-locale-format";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  fireEvent,
  within,
} from "@testing-library/react";
import { checkPattern } from "../../../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../../packages/database/providers/query-provider";

const identity = {
  tenant: { id: "tenant-a" },
  user: { id: "user-a" },
};

const formatDateTime = vi.fn(() => "Formatted post date");

const formatters = {
  ...createLocaleFormatters(SERVER_FORMAT_ENVIRONMENT, true),
  formatDateTime,
};

const { default: Moderation } =
  await import("../../../../../../apps/admin/app/(app)/feed/content-moderation-page-client");

beforeEach(() => {
  identity.tenant.id = "tenant-a";
  identity.user.id = "user-a";
});

let unexpected: Error | undefined;

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

function response(url: string) {
  if (url.includes("publication-policies")) {
    return { policies: [] };
  }

  if (url.includes("comments")) {
    return {
      comments: [
        {
          id: "comment",
          content: "Real comment",
          created_at: "2026-11-10T12:00:00Z",
          author: {
            first_name: "Ada",
            last_name: null,
            avatar_url: null,
            full_name: "Ada",
          },
        },
      ],
      total: 50,
    };
  }

  return {
    posts: [
      {
        id: "real",
        title: null,
        content: "<p>Real update</p>",
        status: "flagged",
        post_type: "Update",
        visibility: "public",
        created_at: "2026-11-10T12:00:00Z",
        author: { first_name: "Lee", last_name: null, avatar_url: null },
      },
    ],
    total: 150,
    stats: { total: 200, flagged: 150, hidden: 2 },
  };
}

function moderation() {
  const initialState: MCBootstrapState = {
    role: "admin",
    capabilities: [],
    tenant: { id: identity.tenant.id, name: "", slug: "" },
    user: {
      id: identity.user.id,
      tenantId: identity.tenant.id,
      role: "admin",
      email: "staff@example.test",
      name: "",
    },
  };

  return (
    <QueryProvider>
      <MCProvider key={identity.tenant.id} initialState={initialState}>
        <LocaleFormatProvider value={formatters}>
          <Moderation />
        </LocaleFormatProvider>
      </MCProvider>
    </QueryProvider>
  );
}

function serveFeed(read: (url: string) => Promise<Response>) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      if (url === "/api/auth/session") {
        if (!identity.user.id) {
          return await new Promise<Response>(() => {});
        }

        return Response.json({
          user: { id: identity.user.id, email: "staff@example.test" },
        });
      }

      if (
        [
          "/api/admin/posts?limit=100&offset=0",
          "/api/admin/posts?reviewState=submitted&status=published&limit=100&offset=0",
          "/api/admin/comments?limit=20",
          "/api/admin/publication-policies",
        ].includes(url)
      ) {
        return await read(url);
      }
    }

    unexpected = new Error(`Unexpected request: ${url}`);

    throw unexpected;
  });
}

function mount() {
  return render(moderation());
}

test("loads server-authorized posts even when the shell identity is unresolved, in four reads (AL-2680: the publication policies are the fourth)", async () => {
  identity.tenant.id = "";
  identity.user.id = "";
  const fetcher = vi.fn(async (url: string) => Response.json(response(url)));
  serveFeed(fetcher);
  mount();
  await expect(screen.findByText("Real update")).resolves.toBeTruthy();
  expect(screen.queryByText("Organization unavailable")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(4);
});

test("shows recent comments without claiming a total when another page exists", async () => {
  serveFeed(
    vi.fn(async (url: string) => {
      const data = response(url);

      return Response.json(
        url.includes("comments")
          ? { ...data, total: null, nextCursor: "more-comments" }
          : data,
      );
    }),
  );
  mount();

  await expect(screen.findByText("Real comment")).resolves.toBeTruthy();
  expect(screen.getByText(/recent comments.*total unavailable/i)).toBeTruthy();
});

test("uses staff labels, semantic badges and the shared date formatter", async () => {
  serveFeed(
    vi.fn(async (url: string) => {
      const data = response(url);

      if ("posts" in data && data.posts) {
        if (!data.posts[0]) {
          throw new Error("Missing post");
        }

        Object.assign(data.posts[0], {
          status: "pending_review",
          post_type: "prayer_request",
          visibility: "partners_only",
          created_at: "2026-11-10T12:00:00Z",
        });
      }

      return Response.json(data);
    }),
  );
  mount();
  await expect(
    screen.findByText("Waiting for review", {
      selector: '[data-slot="badge"]',
    }),
  ).resolves.toBeTruthy();
  expect(
    screen.getByText("Prayer request", { selector: '[data-slot="badge"]' }),
  ).toBeTruthy();
  expect(
    screen.getByText("Partners only", { selector: '[data-slot="badge"]' }),
  ).toBeTruthy();
  expect(screen.getByText("Formatted post date").getAttribute("datetime")).toBe(
    "2026-11-10T12:00:00Z",
  );
  expect(formatDateTime).toHaveBeenCalledWith(
    "2026-11-10T12:00:00Z",
    expect.objectContaining({ month: "short", year: "numeric" }),
  );
  expect(
    screen.queryByText(/pending_review|prayer_request|partners_only/),
  ).toBeNull();
});

test("shows the review queue (AL-2680) and comments with list ranges, and offers no hiding, deleting or export", async () => {
  const fetcher = vi.fn(async (url: string) => Response.json(response(url)));
  serveFeed(fetcher);
  mount();
  await expect(screen.findByText("Real update")).resolves.toBeTruthy();
  expect(
    screen.getByRole("tab", { name: "Queue" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.getByText("Real comment")).toBeTruthy();
  expect(screen.getByText("Updates wait for review")).toBeTruthy();
  expect(
    screen.getByText(
      /unless staff have confirmed the missionary’s security level as Standard, the missionary is not marked do not publish and their publication policy publishes it without review\./,
    ),
  ).toBeTruthy();

  const postsMetric = within(
    screen.getByRole("region", { name: "Moderation summary" }),
  )
    .getByText("Posts")
    .closest<HTMLElement>('[data-slot="metric-card"]');

  expect(
    postsMetric && within(postsMetric).queryByText("200"),
    "The Posts metric must show the feed's organization-wide total of 200",
  ).toBeTruthy();
  expect(screen.getByText("Showing update 1 of 150.")).toBeTruthy();
  expect(screen.getByText("Showing the latest 1 of 50 comments.")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /approve|hide|delete|export/i }),
  ).toBeNull();
  expect(
    fetcher.mock.calls.some(([url]) =>
      url.includes("reviewState=submitted&status=published"),
    ),
  ).toBe(true);
});

test("preserves headings, links and lists without mounting an editable composer", async () => {
  serveFeed(
    vi.fn(async (url: string) => {
      const data = response(url);

      if ("posts" in data && data.posts) {
        if (!data.posts[0]) {
          throw new Error("Missing post");
        }

        data.posts[0].content =
          '<h2>Field report</h2><ul><li>Visit completed</li></ul><p><a href="https://example.org/report">Read the report</a></p>';
      }

      return Response.json(data);
    }),
  );
  mount();
  await expect(
    screen.findByRole("heading", { name: "Field report" }),
  ).resolves.toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Read the report" }).getAttribute("href"),
  ).toBe("https://example.org/report");
  expect(screen.getByText("Visit completed").closest("li")).not.toBeNull();
  expect(document.querySelector('[contenteditable="true"]')).toBeNull();
  expect(screen.queryByRole("toolbar")).toBeNull();
});

test("keeps comment failure separate and retries without hiding loaded posts", async () => {
  let commentsUnavailable = true;

  serveFeed(
    vi.fn(async (url: string) =>
      commentsUnavailable && url.includes("comments")
        ? Response.json({ error: "Comments unavailable" }, { status: 500 })
        : Response.json(response(url)),
    ),
  );
  mount();
  await expect(screen.findByText("Comments unavailable")).resolves.toBeTruthy();
  expect(screen.getByText("Real update")).toBeTruthy();
  commentsUnavailable = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry comments" }));
  await expect(screen.findByText("Real comment")).resolves.toBeTruthy();
  expect(screen.queryByText("Comments unavailable")).toBeNull();
  expect(screen.getByText("Real update")).toBeTruthy();
});

test("does not reuse another tenant's cached content", async () => {
  serveFeed(vi.fn(async (url: string) => Response.json(response(url))));
  const view = mount();
  await screen.findByText("Real update");
  identity.tenant.id = "tenant-b";
  serveFeed(vi.fn(() => new Promise<Response>(() => {})));
  view.rerender(moderation());
  await waitFor(() => expect(screen.queryByText("Real update")).toBeNull());
});

test("keeps rich-text paragraphs readable and searches the loaded real updates", async () => {
  serveFeed(
    vi.fn(async (url: string) => {
      const data = response(url);

      if ("posts" in data && data.posts) {
        if (!data.posts[0]) {
          throw new Error("Missing post");
        }

        data.posts[0].content = JSON.stringify({
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "First paragraph" }],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Second paragraph" }],
            },
          ],
        });
      }

      return Response.json(data);
    }),
  );
  mount();
  expect((await screen.findByText("First paragraph")).tagName).toBe("P");
  expect(screen.getByText("Second paragraph").tagName).toBe("P");
  fireEvent.change(
    screen.getByRole("textbox", { name: "Search loaded updates" }),
    { target: { value: "no matching words" } },
  );
  expect(screen.queryByText("First paragraph")).toBeNull();
  expect(screen.getByText("No updates match")).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Sort updates" })).toBeTruthy();
});

test("prefers a comment author's full name without losing the fallback", async () => {
  serveFeed(
    vi.fn(async (url: string) => {
      const data = response(url);

      if ("comments" in data && data.comments) {
        if (!data.comments[0]) {
          throw new Error("Missing comment");
        }

        Object.assign(data.comments[0].author, { full_name: "Ada Lovelace" });
      }

      return Response.json(data);
    }),
  );
  mount();
  await expect(screen.findByText("Ada Lovelace")).resolves.toBeTruthy();
});

test("keeps author attribution alongside a titled moderation post", async () => {
  serveFeed(
    vi.fn(async (url: string) => {
      const data = response(url);

      return Response.json(
        "posts" in data && data.posts
          ? {
              ...data,
              posts: data.posts.map((post) => ({
                ...post,
                title: "Titled field update",
              })),
            }
          : data,
      );
    }),
  );
  mount();

  const title = await screen.findByRole("heading", {
    name: "Titled field update",
  });

  expect(title.closest("li")?.textContent).toContain("Lee");
});

test("names the moderation tab list and keeps the tabs pattern", async () => {
  serveFeed(vi.fn(async (url: string) => Response.json(response(url))));
  mount();
  await screen.findByText("Real update");
  const list = screen.getByRole("tablist", { name: "Moderation lists" });
  const tabs = list.closest('[data-slot="tabs"]');
  expect(tabs).not.toBeNull();

  if (!tabs) {
    throw new Error("Missing moderation tabs");
  }

  await act(async () => {
    await checkPattern(tabs, "tabs");
  });
});

test("announces the loaded-update match count from a mounted status", async () => {
  serveFeed(vi.fn(async (url: string) => Response.json(response(url))));
  mount();
  await screen.findByText("Real update");

  const scope = screen.getByText(
    /Search, filters and sorting apply to these loaded updates only/,
  );

  const status = scope.querySelector('[role="status"]');
  expect(status).not.toBeNull();
  expect(status?.textContent).toBe("");
  fireEvent.change(
    screen.getByRole("textbox", { name: "Search loaded updates" }),
    { target: { value: "real" } },
  );
  expect(status?.isConnected).toBe(true);
  expect(status?.textContent).toBe("1 match.");
  fireEvent.change(
    screen.getByRole("textbox", { name: "Search loaded updates" }),
    { target: { value: "réäl update" } },
  );
  expect(status?.textContent).toBe("1 match.");
  fireEvent.change(
    screen.getByRole("textbox", { name: "Search loaded updates" }),
    { target: { value: "no matching words" } },
  );
  expect(status?.textContent).toBe("0 match.");
  expect(scope.textContent).toBe(
    "Search, filters and sorting apply to these loaded updates only. 0 match.",
  );
});
