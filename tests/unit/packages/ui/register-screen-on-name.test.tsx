// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { RegisterScreen } from "../../../../packages/ui/components/auth/RegisterScreen";

const SERVER_WORDS =
  "If that address can register, we’ve sent it a link to finish creating your account. If nothing arrives, start again from your organization’s website.";

const sent = () => Response.json({ ok: true, message: SERVER_WORDS });

const registrationRoute = vi.fn<(body: unknown) => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (
        input: string | URL,
        init?: { method?: string; body?: string | null },
      ) => {
        if (
          String(input).endsWith("/api/auth/registration") &&
          init?.method === "POST"
        ) {
          return await registrationRoute(JSON.parse(String(init.body)));
        }

        throw new Error(`Unexpected request from the screen: ${String(input)}`);
      },
    ),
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

describe.each([
  ["on", "1"],
  ["off", ""],
] as const)(
  "registering, with the switch %s, goes through Core's route and its mailed link (N4 2b, ruling D4; AL-2671)",
  (_mode, value) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
    });

    it("asks for the address alone: no password and nothing else is typed before the link is pressed", () => {
      render(<RegisterScreen appId="donor" enabled />);
      expect(screen.getByLabelText("Email")).toBeTruthy();
      expect(screen.queryByLabelText("Password")).toBeNull();
      expect(screen.queryByLabelText("First name")).toBeNull();
      expect(screen.queryByLabelText("Last name")).toBeNull();
      expect(document.querySelector('input[type="password"]')).toBeNull();
      expect([
        ...document.querySelectorAll(
          'input, select, textarea, button, [role="combobox"], [role="radio"], [role="checkbox"]',
        ),
      ]).toEqual([
        screen.getByLabelText("Email"),
        screen.getByRole("button", { name: "Create account" }),
      ]);
    });

    it("asks Core's registration route, never the provider, and answers in the route's own words, which send the person to their organization's website (FR-96)", async () => {
      registrationRoute.mockResolvedValue(sent());
      render(<RegisterScreen appId="donor" enabled />);
      type("Email", "  Ada@Example.com ");
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      await waitFor(() =>
        expect(registrationRoute).toHaveBeenCalledWith({
          email: "ada@example.com",
        }),
      );
      const status = await screen.findByRole("status");
      expect(status.textContent).toContain(SERVER_WORDS);
      expect(status.textContent).toContain("ada@example.com");
      expect(status.textContent).toContain("choose your password");
      expect(status.textContent).toContain(
        "It works once, in whichever browser you open it in.",
      );
      expect(status.textContent).not.toContain("in this browser");
      expect(status.textContent).not.toContain("already have an account");
      expect(status.textContent).not.toContain("reset your password");
    });

    it("says the same to every address: only the address the person typed differs", async () => {
      const said: string[] = [];

      for (const address of ["new@example.com", "registered@example.com"]) {
        registrationRoute.mockResolvedValueOnce(sent());
        const view = render(<RegisterScreen appId="donor" enabled />);
        type("Email", address);
        fireEvent.click(screen.getByRole("button", { name: "Create account" }));
        const { textContent } = await screen.findByRole("status");
        assert.isNotNull(textContent);
        said.push(textContent.replaceAll(address, "<address>"));
        view.unmount();
      }

      expect(said[0]).toContain("<address>");
      expect(said[1]).toBe(said[0]);
    });

    it("claims nothing was sent when a 200 does not carry the route's words", async () => {
      registrationRoute.mockResolvedValue(new Response("<html></html>"));
      render(<RegisterScreen appId="donor" enabled />);
      type("Email", "ada@example.com");
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      await expect(
        screen.findByText(
          "Your account couldn’t be created. Try again in a moment.",
        ),
      ).resolves.toBeTruthy();
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("says in the route's words that no link can be sent now, and gives the general message for any other failure", async () => {
      const error =
        "We can’t send a registration link right now. Try again in a few minutes.";

      registrationRoute.mockResolvedValueOnce(
        Response.json(
          { ok: false, code: "REGISTRATION_UNAVAILABLE", error },
          { status: 503 },
        ),
      );
      render(<RegisterScreen appId="donor" enabled />);
      type("Email", "ada@example.com");
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      await expect(screen.findByText(error)).resolves.toBeTruthy();

      registrationRoute.mockResolvedValueOnce(
        Response.json(
          { ok: false, code: "SOMETHING", error: "anything" },
          { status: 503 },
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      await expect(
        screen.findByText(
          "Your account couldn’t be created. Try again in a moment.",
        ),
      ).resolves.toBeTruthy();
      expect(screen.queryByText("anything")).toBeNull();
    });

    it("sends the return address with the request, and offers sign-in with the address it is given (FR-102)", async () => {
      registrationRoute.mockResolvedValue(sent());
      render(
        <RegisterScreen
          appId="donor"
          enabled
          nextPath="/checkout?fund_id=f"
          loginHref="/login?next=%2Fcheckout%3Ffund_id%3Df"
        />,
      );
      expect(
        screen.getByRole("link", { name: "Sign in" }).getAttribute("href"),
      ).toBe("/login?next=%2Fcheckout%3Ffund_id%3Df");
      type("Email", "ada@example.com");
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      await waitFor(() =>
        expect(registrationRoute).toHaveBeenCalledWith({
          email: "ada@example.com",
          next: "/checkout?fund_id=f",
        }),
      );
    });

    it("in place of the form, says why registration cannot start here", () => {
      render(
        <RegisterScreen
          appId="donor"
          enabled={false}
          disabledNote="Start from the website."
        />,
      );
      expect(screen.getByRole("status").textContent).toBe(
        "Start from the website.",
      );
      expect(screen.queryByLabelText("Email")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Create account" }),
      ).toBeNull();
      expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
    });
  },
);
