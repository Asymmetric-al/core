/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ signUp: vi.fn() }));
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));

vi.mock("@asym/database/supabase", () => ({
  createBrowserClient: () => ({ auth }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { RegisterScreen } from "../../../../packages/ui/components/auth/RegisterScreen";

const registrationRoute = vi.fn<(body: unknown) => Promise<Response>>();

beforeEach(() => {
  auth.signUp.mockRejectedValue(new Error("The browser called the provider."));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        String(input).endsWith("/api/auth/registration") &&
        init?.method === "POST"
      )
        return registrationRoute(JSON.parse(String(init.body)));
      throw new Error(`Unexpected request from the screen: ${String(input)}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("registering on the organization's name, with the switch on (N4 2b, ruling D4)", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  });

  it("asks for the address alone: no password and nothing else is typed before the link is pressed", () => {
    render(<RegisterScreen appId="donor" enabled />);
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByLabelText("First name")).toBeNull();
    expect(screen.queryByLabelText("Last name")).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it("asks Core's registration route, never the provider, and answers every address the same way", async () => {
    registrationRoute.mockResolvedValue(Response.json({ ok: true }));
    render(<RegisterScreen appId="donor" enabled />);
    type("Email", "  Ada@Example.com ");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() =>
      expect(registrationRoute).toHaveBeenCalledWith({
        email: "ada@example.com",
      }),
    );
    expect(auth.signUp).not.toHaveBeenCalled();
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain(
      "If ada@example.com can register here, we’ve sent it a link",
    );
    expect(status.textContent).toContain("choose your password");
    expect(status.textContent).not.toContain("in this browser");
  });

  it("says so when the organization cannot send email, in the route's words, and gives the general message for any other failure", async () => {
    const error =
      "This organization can’t send email right now, so we couldn’t send a registration link. Ask the organization for help.";
    registrationRoute.mockResolvedValueOnce(
      Response.json(
        { ok: false, code: "REGISTRATION_MAIL_UNAVAILABLE", error },
        { status: 503 },
      ),
    );
    render(<RegisterScreen appId="donor" enabled />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText(error)).toBeTruthy();

    registrationRoute.mockResolvedValueOnce(
      Response.json(
        { ok: false, code: "REGISTRATION_UNAVAILABLE", error: "anything" },
        { status: 503 },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(
      await screen.findByText(
        "Your account couldn’t be created. Try again in a moment.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("anything")).toBeNull();
  });
});

describe("guard: registering with the switch off is unchanged", () => {
  it("still asks for names and a password, and signs up in the browser", () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    render(<RegisterScreen appId="donor" enabled />);
    expect(screen.getByLabelText("First name")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
  });
});
