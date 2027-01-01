// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { PageAddressField } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/PageAddressField";
import { CopyDialog } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/PageCopyMenu";

import type { ReactNode } from "react";

const PAGE = "11111111-1111-4111-8111-111111111111";
const PARENT = "22222222-2222-4222-8222-222222222222";
const SITE = "33333333-3333-4333-8333-333333333333";
const UPDATED_AT = "2026-12-16T10:00:00.000Z";

const fixture = vi.hoisted(() => ({
  fields: {
    slug: "team",
    parentPage: "22222222-2222-4222-8222-222222222222",
  },
  info: {
    id: "11111111-1111-4111-8111-111111111111",
    collectionSlug: "pages",
    data: {
      family: "standard",
      parentPage: null,
      site: "33333333-3333-4333-8333-333333333333",
      slug: "team",
    },
  },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-1354: the address controls read Payload's form, document and locale providers, which need a running editor to mount.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    Link: "a",
    useConfig: () => ({
      config: { routes: { admin: "/web-studio", api: "/web-studio-api" } },
    }),
    useDocumentInfo: () => fixture.info,
    useField: ({
      path,
      potentiallyStalePath = path,
    }: {
      path?: "parentPage";
      potentiallyStalePath?: "parentPage" | "slug";
    }) => ({
      path: potentiallyStalePath,
      setValue: () => undefined,
      showError: false,
      value: potentiallyStalePath && fixture.fields[potentiallyStalePath],
    }),
    useFormModified: () => true,
    useLocale: () => ({ code: "en" }),
    WatchCondition: ({ children }: { children: ReactNode }) => children,
  }),
);

type Answer = () => Response | Promise<Response>;

const refused = () => new Response("unavailable", { status: 503 });

const publication = () =>
  Response.json({
    states: { [PARENT]: "public" },
    visibility: { [PARENT]: "shown" },
    paths: { [PARENT]: "/about" },
  });

const pageList = () =>
  Response.json({
    docs: [
      {
        id: PARENT,
        site: SITE,
        title: "About",
        slug: "about",
        family: "standard",
        parentPage: null,
        updatedAt: UPDATED_AT,
      },
    ],
    hasNextPage: false,
  });

const savedPage = () =>
  Response.json({
    id: PAGE,
    updatedAt: UPDATED_AT,
    site: SITE,
    parentPage: PARENT,
    layout: [],
  });

let publicationAnswers: Answer[] = [];
let pageListAnswers: Answer[] = [];
let asked: string[] = [];

function next(answers: Answer[], last: Answer): ReturnType<Answer> {
  return (answers.shift() ?? last)();
}

beforeEach(() => {
  asked = [];
  publicationAnswers = [];
  pageListAnswers = [];

  vi.stubGlobal("fetch", async (input: string) => {
    const { pathname } = new URL(input, "https://admin.test");

    if (pathname === "/web-studio-api/web-studio/page-publication") {
      asked.push("publication");

      return await next(publicationAnswers, publication);
    }

    if (pathname === "/web-studio-api/pages") {
      asked.push("pages");

      return await next(pageListAnswers, pageList);
    }

    if (pathname === `/web-studio-api/pages/${PAGE}`) {
      return savedPage();
    }

    return new Response(null, { status: 404 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const count = (name: string) => asked.filter((entry) => entry === name).length;

const router = {
  back: () => undefined,
  forward: () => undefined,
  prefetch: () => undefined,
  push: () => undefined,
  refresh: () => undefined,
  replace: () => undefined,
  bfcacheId: "web-studio",
};

function renderControl(control: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AppRouterContext value={router}>{control}</AppRouterContext>
    </QueryClientProvider>,
  );
}

const tryAgain = () => screen.getByRole("button", { name: "Try again" });

const copyAddress = () => screen.getByRole("textbox", { name: "Web address" });

async function openCopyWindow() {
  renderControl(
    <CopyDialog id={PAGE} article={false} close={() => undefined} />,
  );
  await screen.findByRole("textbox", { name: "Web address" });
  fireEvent.change(copyAddress(), { target: { value: "team-copy" } });
}

const settled = () =>
  waitFor(() => expect(screen.queryByText("Loading parent…")).toBeNull());

describe("Try again after the full address couldn’t be checked", () => {
  it("asks once for the parent page’s live address while the page list loads", async () => {
    renderControl(<PageAddressField path="slug" />);

    await screen.findByText("Web address: /about/team");
    await screen.findByText("About (/about)");
    expect(count("publication")).toBe(1);
    expect(count("pages")).toBe(1);
  });

  it("checks the parent page’s live address again from the address part", async () => {
    publicationAnswers = [refused];
    renderControl(<PageAddressField path="slug" />);

    await screen.findByText("Couldn’t check the full address.");
    await settled();
    tryAgain().focus();
    fireEvent.click(tryAgain());

    await screen.findByText("Web address: /about/team");
    expect(count("publication")).toBe(2);
    expect(count("pages")).toBe(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Address part" }),
      ),
    );
  });

  it("keeps the button and its focus while it checks and when the check fails again", async () => {
    publicationAnswers = [refused];
    renderControl(<PageAddressField path="slug" />);

    await screen.findByText("Couldn’t check the full address.");
    await settled();

    const { promise, resolve } = Promise.withResolvers<Response>();
    const button = tryAgain();
    button.focus();

    vi.stubGlobal("fetch", () => promise);
    fireEvent.click(button);

    await waitFor(() => expect(button.textContent).toBe("Checking…"));
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);

    resolve(refused());

    await waitFor(() => expect(button.textContent).toBe("Try again"));
    expect(document.activeElement).toBe(button);
    expect(screen.getByText("Couldn’t check the full address.")).toBeTruthy();
  });

  it("asks once for each when the page list failed as well", async () => {
    publicationAnswers = [refused];
    pageListAnswers = [refused];
    renderControl(<PageAddressField path="slug" />);

    await screen.findByText("Couldn’t check the full address.");
    await settled();
    fireEvent.click(tryAgain());

    await screen.findByText("Web address: /about/team");
    await screen.findByText("About (/about)");
    expect(count("publication")).toBe(2);
    expect(count("pages")).toBe(2);
  });

  it("shows the address although the page list fails again", async () => {
    publicationAnswers = [refused];
    pageListAnswers = [refused, refused];
    renderControl(<PageAddressField path="slug" />);

    await screen.findByText("Couldn’t check the full address.");
    await settled();
    fireEvent.click(tryAgain());

    await screen.findByText("Web address: /about/team");
    await settled();
    expect(screen.getByText("Current parent")).toBeTruthy();
    expect(count("publication")).toBe(2);
  });

  it("checks the parent page’s live address again from the copy window", async () => {
    publicationAnswers = [refused];
    await openCopyWindow();

    await screen.findByText("Couldn’t load the full address.");
    await waitFor(() => expect(count("pages")).toBe(1));
    tryAgain().focus();
    fireEvent.click(tryAgain());

    await screen.findByText("/about/team-copy");
    expect(count("publication")).toBe(2);
    expect(count("pages")).toBe(1);
    await waitFor(() => expect(document.activeElement).toBe(copyAddress()));
  });

  it("keeps the copy window’s button until the page list has answered too", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    publicationAnswers = [refused];
    pageListAnswers = [refused, () => promise];
    await openCopyWindow();

    await screen.findByText("Couldn’t load the full address.");
    await waitFor(() => expect(count("pages")).toBe(1));
    const button = tryAgain();
    button.focus();
    fireEvent.click(button);

    await screen.findByText("/about/team-copy");
    expect(button.textContent).toBe("Checking…");
    expect(document.activeElement).toBe(button);

    resolve(pageList());

    await waitFor(() => expect(button.isConnected).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(copyAddress()));
    expect(count("publication")).toBe(2);
    expect(count("pages")).toBe(2);
  });
});
