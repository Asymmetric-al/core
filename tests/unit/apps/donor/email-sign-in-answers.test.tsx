// @vitest-environment jsdom

import "next/dist/server/node-environment-baseline";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { EmailFirstScreen } from "../../../../packages/ui/components/auth/EmailFirstScreen";
import { createSignInVisit, isSignedIn } from "../../auth/sign-in-visit";
import type { Browser } from "../../auth/sign-in-visit";
import { PASSWORD, TENANT_A } from "../../auth/sign-in-world";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const EMAIL = "donor@example.test";
const SCREEN_WAIT_MS = 5000;

configure({ asyncUtilTimeout: SCREEN_WAIT_MS });

const router = {
  bfcacheId: "email-sign-in-answers",
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<(href: string) => void>(),
  refresh: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
};

const mailBody = z.object({ email: z.string(), next: z.string().optional() });
const codeBody = z.object({ code: z.string() });
const passwordBody = z.object({ email: z.string(), password: z.string() });

let visit: ReturnType<typeof createSignInVisit>;
let browser: Browser;

function show(nextPath: string | null = null) {
  return render(
    <AppRouterContext value={router}>
      <EmailFirstScreen
        organization="Hope Mission"
        title="Sign in to Hope Mission"
        subtitle="Access your donor account"
        nextPath={nextPath}
        codeAsked={false}
      />
    </AppRouterContext>,
  );
}

async function askForMail(email = EMAIL) {
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: email },
  });
  fireEvent.click(screen.getByRole("button", { name: "Email me a link" }));
  await screen.findByRole("heading", { name: "Check your email" });
}

function enterCode(typed: string) {
  fireEvent.change(screen.getByLabelText("Code from the email"), {
    target: { value: typed },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

function enterPassword(password: string) {
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: EMAIL },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Use a password instead" }),
  );
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: password },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

async function arrival() {
  await waitFor(() => expect(router.replace).toHaveBeenCalledOnce());

  return {
    to: router.replace.mock.lastCall?.[0],
    signedIn: isSignedIn(browser),
  };
}

beforeEach(() => {
  visit = createSignInVisit();
  visit.install();
  browser = new Map();
  const server = globalThis.fetch;
  const realTimeout = globalThis.setTimeout;
  vi.stubGlobal("setTimeout", (run: () => void, milliseconds = 0) =>
    realTimeout(
      run,
      milliseconds === 1000 || milliseconds === 2000 ? 0 : milliseconds,
    ),
  );

  const routes = new Map<string, (body: unknown) => Promise<Response>>([
    [
      "/api/auth/sign-in-link",
      (body) => {
        const { email, next } = mailBody.parse(body);

        return visit.askMail(email, { browser, next });
      },
    ],
    [
      "/api/auth/sign-in-code",
      (body) => visit.enterCode(codeBody.parse(body).code, { browser }),
    ],
    [
      "/api/auth/sign-in",
      (body) => {
        const { email, password } = passwordBody.parse(body);

        return visit.enterPassword(email, password, { browser });
      },
    ],
  ]);

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const answer = routes.get(z.string().catch("").parse(input));

      return await (answer
        ? answer(JSON.parse(z.string().parse(init?.body)))
        : server(input, init));
    },
  );
});

afterEach(async () => {
  cleanup();
  await visit.settle();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("the email-first screen with the answers its routes give (AL-2671 FR-59, FR-87)", () => {
  it("signs a new person in with the code of the mail and goes where the route says", async () => {
    show("/donor-dashboard/history");
    await askForMail();
    const { code } = await visit.readMail(EMAIL);
    enterCode(` ${code.slice(0, 4)} ${code.slice(4)}`);
    await expect(arrival()).resolves.toEqual({
      to: "/donor-dashboard/history",
      signedIn: true,
    });
  });

  it("leads a person without a giving record to the page that says so", async () => {
    visit.world.records.set(TENANT_A, "none");
    show();
    await askForMail();
    enterCode((await visit.readMail(EMAIL)).code);
    await expect(arrival()).resolves.toEqual({
      to: "/no-access",
      signedIn: true,
    });
  });

  it("signs a person with an account here in with their password", async () => {
    visit.world.addLogin(EMAIL);
    visit.world.members.add(`${TENANT_A}|${EMAIL}`);
    show();
    enterPassword(PASSWORD);
    await expect(arrival()).resolves.toEqual({
      to: "/donor-dashboard",
      signedIn: true,
    });
  });

  it("says so when the password is wrong or belongs to an account elsewhere", async () => {
    visit.world.addLogin(EMAIL);
    show();
    enterPassword(PASSWORD);
    await screen.findByText(
      "We couldn’t sign you in with that email and password. Check them, or ask for an email with a sign-in link.",
    );
    expect(isSignedIn(browser)).toBe(false);
  });

  it("asks for a valid address when the route refuses it", async () => {
    show();
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: `${"a".repeat(320)}@example.test` },
    });
    fireEvent.click(screen.getByRole("button", { name: "Email me a link" }));
    await screen.findByText("Enter a valid email address.");
    expect(screen.queryByLabelText("Code from the email")).toBeNull();
  });

  it.each([
    [
      "a code that is none",
      () => undefined,
      () => "1234",
      "Enter the 8 digits from the email.",
    ],
    [
      "a wrong code",
      () => undefined,
      (code: string) => (code === "00000000" ? "00000001" : "00000000"),
      "That code didn’t work. Check it, or send a new email.",
    ],
    [
      "a busy auth server",
      () => visit.world.verify.push("busy", "busy", "busy"),
      (code: string) => code,
      "Many people are signing in from here right now. Wait a minute, then enter the code again.",
    ],
    [
      "an auth server that is down",
      () => visit.world.down.add("provider"),
      (code: string) => code,
      "Sign-in isn’t available right now. Try again in a few minutes.",
    ],
  ])("finds the words for %s", async (_what, prepare, typed, words) => {
    show();
    await askForMail();
    const { code } = await visit.readMail(EMAIL);
    prepare();
    enterCode(typed(code));
    await screen.findByText(words);
    expect(screen.getByLabelText("Code from the email")).toHaveProperty(
      "value",
      typed(code),
    );
    expect(isSignedIn(browser)).toBe(false);
  });

  it("goes back to the address when the code could not be given back", async () => {
    show();
    await askForMail();
    const { code } = await visit.readMail(EMAIL);
    visit.world.down.add("provider");
    visit.world.limited.add("release");
    enterCode(code);
    await screen.findByText(
      "We couldn’t finish signing you in. Ask for a new email.",
    );
    expect(screen.getByLabelText("Email")).toHaveProperty("value", EMAIL);
  });

  it("offers to sign out when another person is signed in in this browser", async () => {
    visit.world.addLogin("other@example.test");
    const other = await visit.askForMail("other@example.test", { browser });
    await visit.enterCode(other.code, { browser });
    show();
    await askForMail();
    enterCode((await visit.readMail(EMAIL)).code);
    await screen.findByText(
      "You’re signed in with a different account in this browser. Sign out, then enter the code again.",
    );
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });
});
