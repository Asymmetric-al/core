// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { WebStudioDocument } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document";
import { StudioTopBar } from "../../../../apps/admin/src/cms-ui/web-studio/shell/studio-top-bar";
import {
  keepTurnHere,
  loadedSaveKey,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save";
import { never } from "./web-studio-deletion";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The account menu reads Payload user and route configuration outside its admin provider while Core handles the actual sign-out.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    useAuth: () => ({ user: { id: "editor-1", email: "editor@example.org" } }),
    Link: ({ href, children, ...props }: React.ComponentProps<"a">) => (
      <a href={href} {...props}>
        {children}
      </a>
    ),
    useConfig: () => ({
      config: {
        admin: { routes: { account: "/account", logout: "/logout" } },
        routes: { admin: "/web-studio" },
      },
    }),
  }),
);

afterEach(() => {
  cleanup();

  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

// The bar renders each width's form; CSS shows one per breakpoint.
function byClass(container: HTMLElement, selector: string) {
  const element = container.querySelector(selector);

  if (!(element instanceof HTMLElement)) {
    throw new TypeError(`${selector} missing`);
  }

  return element;
}

test("gives phones a back link to the section instead of a back row on the page", () => {
  const { container } = render(
    <StudioTopBar sectionLabel="Pages" currentLabel="Local CMS Home" />,
  );

  const back = byClass(container, "header a.sm\\:hidden");
  expect(back.textContent).toBe("Pages");
  // The document's own heading names it; the phone back link does not
  // repeat the title.
  expect(back.getAttribute("href")).toBe("/web-studio/collections/pages");
});

test("gives small tablets a linked section crumb before the current page", () => {
  const { container } = render(
    <StudioTopBar sectionLabel="Pages" currentLabel="Local CMS Home" />,
  );

  const crumb = byClass(container, "header .sm\\:block.lg\\:hidden");
  const link = crumb.querySelector("a");
  expect(link?.textContent).toBe("Pages");
  expect(link?.getAttribute("href")).toBe("/web-studio/collections/pages");
  expect(crumb.querySelector('[aria-current="page"]')?.textContent).toBe(
    "Local CMS Home",
  );
});

test("keeps a section's own page name alone on phones", () => {
  const { container } = render(<StudioTopBar sectionLabel="Pages" />);
  const phone = byClass(container, "header .lg\\:hidden");
  expect(phone.querySelector("a")).toBeNull();
  expect(phone.textContent).toBe("Pages");
  expect(container.querySelector("header a.sm\\:hidden")).toBeNull();
  expect(screen.getByText("Staff only")).toBeTruthy();
});

// Council on the joined release, JC3: a person in two organizations must
// see which one Web Studio works in without opening the account menu, and
// the way back leads to that organization's home in Mission Control.
test("names the organization Web Studio works in in the bar itself, and leads back to its home in Mission Control", () => {
  const organization = {
    name: "Bravo Mission",
    canSwitch: true,
    missionControlHref: "/00000000-0000-0000-0000-000000000002",
  };

  const scope = {
    userId: "00000000-0000-4000-8000-0000000000c1",
    tenantId: "00000000-0000-0000-0000-000000000002",
    assignmentId: "00000000-0000-4000-8000-0000000000b1",
    addressPrefix: "",
  };

  const request = vi
    .fn<typeof fetch>()
    .mockRejectedValue(new Error("Unexpected Web Studio request"));

  vi.stubGlobal("fetch", request);
  window.history.replaceState(null, "", "/web-studio/collections/pages");
  render(
    <WebStudioDocument organization={organization} scope={scope}>
      <StudioTopBar sectionLabel="Pages" />
    </WebStudioDocument>,
  );
  expect(request).not.toHaveBeenCalled();
  const bar = screen.getByRole("banner");
  // The account menu is closed: its content is not in the page.
  expect(screen.queryByRole("menu")).toBeNull();
  expect(within(bar).getByText("Bravo Mission")).toBeTruthy();
  expect(
    within(bar)
      .getByRole("link", { name: "Mission Control" })
      .getAttribute("href"),
  ).toBe("/00000000-0000-0000-0000-000000000002");
});

// Payload's own logout only ends Payload's side: with its local strategy
// off it runs the collection's afterLogout hook and leaves the Supabase
// session signed in, which a shared computer would keep (coordinator's
// ruling on the joined release). Web Studio's "Log out" is Mission
// Control's own sign-out: the server ends the session, and the login page
// loads as a new document.
async function openAccountMenu() {
  render(<StudioTopBar sectionLabel="Pages" />);
  fireEvent.click(screen.getByRole("button", { name: /account menu/ }));
  const logOut = await screen.findByRole("menuitem", { name: "Log out" });
  const assign = vi.fn();
  vi.stubGlobal("location", {
    protocol: document.location.protocol,
    host: document.location.host,
    origin: document.location.origin,
    href: document.location.href,
    pathname: document.location.pathname,
    assign,
  });

  return { assign, logOut };
}

test("logs out through Mission Control's sign-out, not Payload's logout page", async () => {
  const { assign, logOut } = await openAccountMenu();
  expect(logOut.getAttribute("href")).toBeNull();
  expect(logOut.closest("a")).toBeNull();

  const request = vi.fn(async (path: string, init: RequestInit) => {
    if (path !== "/api/auth/signout" || init.method !== "POST") {
      throw new Error(`Unexpected sign-out request ${path}`);
    }

    return Response.json({ ok: true });
  });

  vi.stubGlobal("fetch", request);
  fireEvent.click(logOut);
  await waitFor(() =>
    expect(assign).toHaveBeenCalledExactlyOnceWith("/login?reason=signed_out"),
  );
  // Its default: the server's sign-out first, then the login page as a
  // document.
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "/api/auth/signout",
    expect.objectContaining({ method: "POST" }),
  );
  expect(request).toHaveBeenCalledBefore(assign);
});

test("gives back what I was editing before it logs out, and waits for no answer", async () => {
  keepTurnHere(loadedSaveKey("pages", "about-us"));
  const { assign, logOut } = await openAccountMenu();

  const request = vi.fn((_path: string, init: RequestInit) =>
    init.method === "DELETE"
      ? never()
      : Promise.resolve(Response.json({ ok: true })),
  );

  vi.stubGlobal("fetch", request);
  fireEvent.click(logOut);
  await waitFor(() => expect(assign).toHaveBeenCalledOnce());

  const ownLock = new URLSearchParams({
    "where[document.relationTo][equals]": "pages",
    "where[document.value][equals]": "about-us",
    "where[user.value][equals]": "editor-1",
  });

  expect(
    request.mock.calls.map(([path, { method }]) => `${method} ${path}`),
  ).toEqual([
    `DELETE /web-studio/api/payload-locked-documents?${ownLock}`,
    "POST /api/auth/signout",
  ]);
});
