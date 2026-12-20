// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useContext } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { RouterAdapterContext } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { NextRouterAdapter } from "../../../apps/admin/src/cms/payload-next-router-adapter";

import type { RouterAdapterContextValue } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";

/**
 * Payload navigates through the router adapter Web Studio gives it: its
 * links, and its leave-without-saving dialog, which catches every link click
 * on a page with unsaved changes and, once the person confirms, pushes the
 * link's address. Only a Web Studio page may be reached by a client
 * navigation; anything else, such as the organization chooser or Mission
 * Control, is a document load, so switching organization or leaving Web
 * Studio never keeps the old organization's page (AL-2675, council C1, C12).
 */

const next = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
  forward: vi.fn(),
  bfcacheId: "studio",
};

const assign = vi.fn<(href: string) => void>();
const replace = vi.fn<(href: string) => void>();

// The document is a Web Studio list, as when Payload's list calls the router.
const LIST = "/web-studio/collections/pages";

beforeEach(() => {
  window.history.replaceState(null, "", LIST);
  const { href, origin, pathname, search, hash } = window.location;

  vi.stubGlobal(
    "window",
    Object.create(window, {
      location: {
        value: { href, origin, pathname, search, hash, assign, replace },
      },
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function payloadRouter(): RouterAdapterContextValue["router"] {
  let router: RouterAdapterContextValue["router"] | null = null;

  function Probe() {
    router = useContext(RouterAdapterContext).router;

    return null;
  }

  render(
    <AppRouterContext value={next}>
      <PathnameContext value="/web-studio/collections/pages/7">
        <PathParamsContext value={{}}>
          <SearchParamsContext value={new URLSearchParams()}>
            <NextRouterAdapter>
              <Probe />
            </NextRouterAdapter>
          </SearchParamsContext>
        </PathParamsContext>
      </PathnameContext>
    </AppRouterContext>,
  );

  if (router === null) {
    throw new Error("no router adapter");
  }

  return router;
}

test("keeps a Web Studio page a client navigation", async () => {
  const router = payloadRouter();
  router.push("/web-studio/collections/pages/8", { scroll: false });
  await router.replace("/web-studio/collections/pages?page=2");

  expect(next.push).toHaveBeenCalledWith("/web-studio/collections/pages/8", {
    scroll: false,
  });
  expect(next.replace).toHaveBeenCalledWith(
    "/web-studio/collections/pages?page=2",
    undefined,
  );
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

// Payload's list search, sort and paging, and its bulk actions, replace the
// query alone (ListQuery's `router.replace(search)`); a relative address or
// a hash stays on the page too (council round 2, CR1).
test.each([
  ["a query alone", "?page=2&sort=-title"],
  ["an empty address", ""],
  ["a relative path", "pages/7"],
  ["a hash", "#columns"],
])("keeps %s a client navigation", async (_label, href) => {
  const router = payloadRouter();
  const replacement = router.replace(href, { scroll: false });
  router.push(href);
  await replacement;

  expect(next.replace).toHaveBeenCalledWith(href, { scroll: false });
  expect(next.push).toHaveBeenCalledWith(href, undefined);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

// The join (slice A's helpers under Web Studio's adapter): a navigation that
// stays inside Web Studio loads no document, so Payload's refresh, which its
// forms and lists call after a save, still reaches the router (slice A turns
// refresh off only while a document load is in flight).
test("still refreshes after a navigation that stayed inside Web Studio", async () => {
  const router = payloadRouter();
  router.push("/web-studio/collections/pages/8");
  const replacement = router.replace("?page=2");
  router.refresh();
  await replacement;

  expect(next.push).toHaveBeenCalledOnce();
  expect(next.replace).toHaveBeenCalledOnce();
  expect(next.refresh).toHaveBeenCalledOnce();
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("loads a relative path that climbs out of Web Studio as a document", () => {
  const router = payloadRouter();
  router.push("../../../people");

  expect(assign).toHaveBeenCalledExactlyOnceWith("../../../people");
  expect(replace).not.toHaveBeenCalled();
  expect(next.push).not.toHaveBeenCalled();
});

test.each([
  ["the organization chooser", "/web-studio/organization?next=%2Fweb-studio"],
  ["Mission Control", "/"],
  ["a Mission Control page", "/people"],
  ["a REST route", "/web-studio/api/pages"],
  ["another origin", "https://elsewhere.example/web-studio"],
])("loads %s as a document", (_label, href) => {
  const router = payloadRouter();
  router.push(href);

  expect(assign).toHaveBeenCalledExactlyOnceWith(href);
  expect(replace).not.toHaveBeenCalled();
  expect(next.push).not.toHaveBeenCalled();
});

test("replaces the entry when Payload replaces it", async () => {
  const router = payloadRouter();
  await router.replace("/web-studio/organization?next=%2Fweb-studio");

  expect(replace).toHaveBeenCalledExactlyOnceWith(
    "/web-studio/organization?next=%2Fweb-studio",
  );
  expect(assign).not.toHaveBeenCalled();
  expect(next.replace).not.toHaveBeenCalled();
});
