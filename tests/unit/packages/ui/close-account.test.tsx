// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CloseAccount } from "../../../../packages/ui/components/auth/close-account";
import { observeDocumentLoads } from "../../apps/donor/donor-policy-navigation-fixture";

type Answer = () => Response | Promise<Response>;

const answers = new Map<string, Answer>();
const sent: { key: string; body: unknown }[] = [];

const ok = (
  body: {
    delivery?: string;
    status?: string;
    stopsMonthlyGifts?: boolean;
  } = {},
) => Response.json({ ok: true, ...body });

const refusal = (code: string, error: string, status = 409) =>
  Response.json(
    { ok: false, code: `ACCOUNT_CLOSURE_${code}`, error },
    { status },
  );

beforeEach(() => {
  observeDocumentLoads();
  sent.length = 0;
  answers.clear();
  answers.set("GET /api/auth/account-closure", () =>
    Response.json({ available: true }),
  );
  answers.set("POST /api/auth/account-closure/code", () =>
    ok({ delivery: "sent" }),
  );
  answers.set("POST /api/auth/account-closure/proof", () => ok());
  answers.set("POST /api/auth/account-closure", () =>
    ok({ status: "closed", stopsMonthlyGifts: true }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(
        input instanceof Request ? input : new URL(input, location.href),
        init,
      );

      const key = `${request.method} ${new URL(request.url).pathname}`;
      const answer = answers.get(key);

      if (!answer) {
        throw new Error(`Unexpected request: ${key}`);
      }

      if (request.method === "POST") {
        sent.push({ key, body: await request.json() });
      }

      return await answer();
    }),
  );
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

async function atCode() {
  render(<CloseAccount />);
  fireEvent.click(await screen.findByRole("button", { name: "Send a code" }));

  return await screen.findByRole("textbox", { name: "Code from the email" });
}

async function atConfirmation() {
  fireEvent.change(await atCode(), { target: { value: "1234 5678" } });
  press("Check code");

  return await screen.findByRole("alertdialog");
}

describe("closing your own account from settings", () => {
  it.each([
    ["it is off", () => Response.json({ available: false })],
    ["the answer fails", () => new Response(null, { status: 503 })],
    ["the answer is unreadable", () => new Response("<html>")],
  ])("offers nothing while %s", async (_case, answer) => {
    answers.set("GET /api/auth/account-closure", answer);
    const { container } = render(<CloseAccount />);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(container.textContent).toBe("");
  });

  it("closes only after a code and a separate confirmation", async () => {
    const dialog = await atConfirmation();
    expect(dialog.textContent).toMatch(/can’t be undone/);
    expect(sent).toEqual([
      { key: "POST /api/auth/account-closure/code", body: {} },
      {
        key: "POST /api/auth/account-closure/proof",
        body: { code: "1234 5678" },
      },
    ]);

    press("Close my account");
    await screen.findByText("Your account is closed");
    expect(sent.at(-1)).toEqual({
      key: "POST /api/auth/account-closure",
      body: { confirm: true },
    });
    expect(screen.getByRole("alertdialog").textContent).toMatch(/monthly gift/);
    expect(
      screen.queryByRole("button", { name: "Keep my account" }),
    ).toBeNull();
  });

  it("closes nothing when the person keeps the account", async () => {
    await atConfirmation();
    press("Keep my account");
    await vi.waitFor(() =>
      expect(screen.queryByRole("alertdialog")).toBeNull(),
    );
    expect(sent.map(({ key }) => key)).not.toContain(
      "POST /api/auth/account-closure",
    );
    expect(
      screen.getByRole("button", { name: "Continue to close" }),
    ).toBeDefined();
  });

  it("shows a last administrator what to do, and can try again", async () => {
    answers.set("POST /api/auth/account-closure", () =>
      refusal("LAST_ADMINISTRATOR", "Make someone else an administrator."),
    );
    await atConfirmation();
    press("Close my account");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Make someone else an administrator.",
    );

    answers.set("POST /api/auth/account-closure", () =>
      ok({ status: "closed", stopsMonthlyGifts: false }),
    );
    press("Close my account");
    await screen.findByText("Your account is closed");
  });

  it("keeps the last step open after a lost answer, and doesn't claim a result", async () => {
    answers.set("POST /api/auth/account-closure", () => {
      throw new TypeError("offline");
    });
    await atConfirmation();
    press("Close my account");
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /couldn’t confirm whether/,
    );

    answers.set("POST /api/auth/account-closure", () =>
      refusal("SIGNED_OUT", "Sign in again.", 401),
    );
    press("Close my account");
    await vi.waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(
        /may already be closed/,
      ),
    );
  });

  it.each([
    ["TRY_AGAIN", "Your account is still open. Try again."],
    ["NOT_CLOSED", "We couldn’t close your account, and nothing has changed."],
    ["REFUSED", "Your account is still open."],
  ])(
    "claims no result for a %s answer that follows a lost one",
    async (code, error) => {
      answers.set("POST /api/auth/account-closure", () => {
        throw new TypeError("offline");
      });
      await atConfirmation();
      press("Close my account");
      await screen.findByRole("alert");

      for (const key of ["", "/code"]) {
        answers.set(`POST /api/auth/account-closure${key}`, () =>
          refusal(code, error, 503),
        );
      }

      for (const attempt of [2, 3]) {
        press("Close my account");
        await vi.waitFor(() => {
          expect(
            sent.filter(({ key }) => key === "POST /api/auth/account-closure"),
          ).toHaveLength(attempt);
          expect(screen.getByRole("alert").textContent).toMatch(
            /couldn’t confirm whether/,
          );
        });
      }

      expect(
        screen.queryByRole("button", { name: "Keep my account" }),
      ).toBeNull();
      press("Go back");
      await vi.waitFor(() =>
        expect(screen.queryByRole("alertdialog")).toBeNull(),
      );
      expect(screen.getByRole("alert").textContent).toMatch(
        /couldn’t confirm whether/,
      );
    },
  );

  it.each([
    [
      "an answer from outside the closure route",
      () =>
        Response.json(
          { code: "SESSION_UNAVAILABLE", error: "Session unavailable." },
          { status: 503 },
        ),
    ],
    ["a failure with no code", () => new Response(null, { status: 502 })],
    [
      "a general failure",
      () => refusal("TRY_AGAIN", "Your account is still open.", 503),
    ],
    [
      "a close the server couldn’t confirm",
      () => refusal("NOT_CLOSED", "Nothing has changed.", 503),
    ],
  ])("claims no result after %s on the first try", async (_case, answer) => {
    answers.set("POST /api/auth/account-closure", answer);
    await atConfirmation();
    press("Close my account");
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /couldn’t confirm whether/,
    );
  });

  it("believes a definite refusal again, even after a lost answer", async () => {
    answers.set("POST /api/auth/account-closure", () => {
      throw new TypeError("offline");
    });
    await atConfirmation();
    press("Close my account");
    await screen.findByRole("alert");
    answers.set("POST /api/auth/account-closure", () =>
      refusal("LAST_ADMINISTRATOR", "Make someone else an administrator."),
    );
    press("Close my account");
    await vi.waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Make someone else an administrator.",
      ),
    );
    expect(
      screen.getByRole("button", { name: "Keep my account" }),
    ).toBeDefined();
  });

  it("doesn’t say the account is open when a code request fails", async () => {
    answers.set("POST /api/auth/account-closure/code", () => {
      throw new TypeError("offline");
    });
    render(<CloseAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Send a code" }));
    expect((await screen.findByRole("alert")).textContent).not.toMatch(/open/);
  });

  it("moves focus to the code field after each send", async () => {
    const field = await atCode();
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
    const again = screen.getByRole("button", { name: "Send a new code" });
    again.focus();
    fireEvent.click(again);
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
  });

  it("moves focus to the heading of the result", async () => {
    await atConfirmation();
    press("Close my account");
    const title = await screen.findByText("Your account is closed");
    await vi.waitFor(() => expect(document.activeElement).toBe(title));
  });

  it("returns focus to the way on when the person keeps the account", async () => {
    await atConfirmation();
    press("Keep my account");
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Continue to close" }),
      ),
    );
  });

  it("goes back for a new code when the old one ran out", async () => {
    answers.set("POST /api/auth/account-closure", () =>
      refusal("PROOF_REQUIRED", "Your code has expired."),
    );
    await atConfirmation();
    press("Close my account");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Your code has expired.",
    );
    const again = await screen.findByRole("button", { name: "Send a code" });
    await vi.waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement).toBe(again);
    });
  });

  it("marks a refused code on its field and keeps it", async () => {
    answers.set("POST /api/auth/account-closure/proof", () =>
      refusal("CODE_REFUSED", "That code didn’t work.", 422),
    );
    const field = await atCode();
    fireEvent.change(field, { target: { value: "12345678" } });
    press("Check code");
    await screen.findByText("That code didn’t work.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field).toHaveProperty("value", "12345678");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("says when a code could not be sent", async () => {
    answers.set("POST /api/auth/account-closure/code", () =>
      refusal("MAIL_NOT_SENT", "We couldn’t send a code.", 503),
    );
    render(<CloseAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Send a code" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "We couldn’t send a code.",
    );
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("sends nothing from a page opened for an earlier sign-in", async () => {
    const { DocumentScopeProvider, retireDocumentScope } =
      await import("../../../../packages/database/document-scope");

    vi.stubGlobal(
      "location",
      Object.assign(new URL(window.location.href), { reload: vi.fn() }),
    );

    render(<CloseAccount />);

    const button = await screen.findByRole("button", { name: "Send a code" });

    const page = render(
      <DocumentScopeProvider
        scope={{
          userId: "user-one",
          tenantId: "tenant-one",
          assignmentId: "assignment-one",
          addressPrefix: "/tenant-one",
        }}
      >
        <span />
      </DocumentScopeProvider>,
    );

    page.unmount();
    retireDocumentScope();
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /different sign-in/,
    );
    expect(sent).toEqual([]);
  });
});
