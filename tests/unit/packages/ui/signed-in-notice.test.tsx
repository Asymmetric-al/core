// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { toast } from "sonner";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { SignedInNotice } from "../../../../packages/ui/components/auth/SignedInNotice";
import { Toaster } from "../../../../packages/ui/components/shadcn/sonner";

import { setBrowserCookie } from "./clear-clipboard-reset";

const WORDS = "You’re signed in as ada@example.com.";

const sessionRoute = vi.fn<() => Promise<Response>>();
const signOutRoute = vi.fn<() => Promise<Response>>();
const unexpected: string[] = [];

const signedIn = () =>
  Response.json({
    user: {
      id: "00000000-0000-4000-9000-0000000000d1",
      email: "ada@example.com",
    },
  });

const markArrival = () => setBrowserCookie("signed-in=1; Path=/; SameSite=Lax");
const arrivalMarked = () => /(?:^|; )signed-in=1/.test(document.cookie);

beforeEach(() => {
  unexpected.length = 0;
  sessionRoute.mockImplementation(async () => signedIn());
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: { method?: string }) => {
      if (String(input) === "/api/auth/session") {
        return await sessionRoute();
      }

      if (String(input) === "/api/auth/signout" && init?.method === "POST") {
        return await signOutRoute();
      }

      unexpected.push(String(input));
      throw new Error(`Unexpected request from the notice: ${String(input)}`);
    }),
  );
});

afterEach(() => {
  toast.dismiss();
  cleanup();
  setBrowserCookie("signed-in=; Path=/; Max-Age=0");
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected, []);
});

const page = () => (
  <StrictMode>
    <SignedInNotice />
    <Toaster />
  </StrictMode>
);

const settled = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 50);
  });

describe("the notice of who is signed in", () => {
  it("says and asks nothing on every other page", async () => {
    render(page());
    await settled();
    expect(sessionRoute).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("signed in as");
  });

  it("names the account after a link that this browser did not ask for, once, in a polite region", async () => {
    markArrival();
    const first = render(page());
    const words = await screen.findByText(WORDS);
    expect(screen.getAllByText(WORDS)).toHaveLength(1);
    expect(words.closest("[aria-live]")?.getAttribute("aria-live")).toBe(
      "polite",
    );
    expect(arrivalMarked()).toBe(false);

    first.unmount();
    toast.dismiss();
    sessionRoute.mockClear();
    render(page());
    await settled();
    expect(screen.queryByText(WORDS)).toBeNull();
    expect(sessionRoute).not.toHaveBeenCalled();
  });

  it("stays until the person closes it", async () => {
    markArrival();
    render(page());
    await screen.findByText(WORDS);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByText(WORDS)).toBeNull());
    expect(signOutRoute).not.toHaveBeenCalled();
  });

  it("lets the person sign out from there", async () => {
    signOutRoute.mockResolvedValue(
      Response.json({ error: "Try again." }, { status: 500 }),
    );
    vi.stubGlobal("alert", vi.fn<typeof alert>());
    markArrival();
    render(page());
    fireEvent.click(
      await screen.findByRole("button", { name: "Not you? Sign out" }),
    );
    await waitFor(() => expect(signOutRoute).toHaveBeenCalledOnce());
  });

  it("waits for the next page when the account cannot be read", async () => {
    sessionRoute.mockImplementation(async () =>
      Response.json({ user: null }, { status: 503 }),
    );
    markArrival();
    render(page());
    await waitFor(() => expect(sessionRoute.mock.calls).not.toEqual([]));
    await settled();
    expect(document.body.textContent).not.toContain("signed in as");
    expect(arrivalMarked()).toBe(true);
  });
});
