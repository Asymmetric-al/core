// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import ApprovalPolicyPage from "../../../../../apps/admin/app/(app)/settings/approval-policy/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const first = {
  ownershipMode: "one_approver",
  stronger: ["receipt_correction"],
  suppressed: ["metadata_update"],
  secondApproverAmountCents: null as number | null,
  source: "default",
  approvers: 1,
  waiting: 2,
  revision: "none",
};

let stored = first;
const write = vi.fn<(body: unknown) => Response | Promise<Response>>();
const reads = vi.fn<() => void>();
let readFails = false;
let client: QueryClient;

function read() {
  reads();

  return readFails ? new Response("", { status: 500 }) : Response.json(stored);
}

function show(capabilities = ["contributions.manage_settings"]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (url === "/api/auth/session") {
        return Response.json({
          user: { id: "staff", email: "staff@example.test" },
        });
      }

      return init?.method === "PUT"
        ? await write(JSON.parse(z.string().parse(init.body)))
        : read();
    }),
  );

  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  render(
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
        <ApprovalPolicyPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

const OUT_OF_DATE = "What you see below may be out of date.";

const amount = () =>
  screen.getByRole("textbox", { name: /amount that needs a second approver/i });

const change = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

const confirmBox = () =>
  screen.getByRole("checkbox", { name: /I have read what this would do/i });

const saveButton = () => screen.getByRole("button", { name: "Save policy" });

async function fill(value: string) {
  await screen.findByText(/This is Core’s default/);
  change(amount(), value);
  change(screen.getByLabelText("Reason"), "The board asked for this");
  fireEvent.click(confirmBox());
}

beforeEach(() => {
  stored = first;
  readFails = false;
  write.mockReturnValue(
    Response.json({ ...first, secondApproverAmountCents: 50_000 }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("shows whose choice the rule is and what a new amount would do before anything is saved", async () => {
  show();
  await fill("500");

  expect(
    screen.getByText(/^Above \$500\.00, a second person must approve a refund/),
  ).toBeTruthy();
  expect(screen.getByText(/^2 requests are waiting now/)).toBeTruthy();
  expect(
    screen.getByText(/^Only 1 person in your organization may approve/),
  ).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});

test("says why an organization keeps one approver, or asks for a second person", async () => {
  show();
  await screen.findByText(/This is Core’s default/);

  expect(
    screen.getByText(
      /One approver suits a small office: one authorized person can act at once, with a reason, a confirmation and a record every time\./,
    ),
  ).toBeTruthy();
  expect(screen.getByText(/A second person catches mistakes/)).toBeTruthy();
});

test("shows the saved policy, marked as possibly out of date, when it cannot be read again", async () => {
  show();
  await fill("500");
  readFails = true;
  fireEvent.click(saveButton());

  await screen.findByText(OUT_OF_DATE);
  expect(
    screen.getByText(
      /One approver, and a second one above \$500\.00\. Your organization chose this\./,
    ),
  ).toBeTruthy();
  expect(amount()).toHaveProperty("value", "500.00");
  expect(screen.queryByText("Now:")).toBeNull();

  readFails = false;
  stored = {
    ...first,
    secondApproverAmountCents: 50_000,
    source: "chosen",
    revision: "b",
  };
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Now:");
  expect(screen.queryByText(OUT_OF_DATE)).toBeNull();
});

test("does not call the old policy the present one after a lost answer and a failed read", async () => {
  write.mockReturnValue(new Response("", { status: 502 }));
  show();
  await fill("500");
  readFails = true;
  fireEvent.click(saveButton());

  await screen.findByText(OUT_OF_DATE);
  expect(screen.getByText("The policy may have been saved")).toBeTruthy();
  expect(screen.queryByText("Now:")).toBeNull();
  expect(amount()).toHaveProperty("value", "500");

  readFails = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Now:");
  expect(screen.queryByText(OUT_OF_DATE)).toBeNull();
  expect(amount()).toHaveProperty("value", "500");
});

test("takes the confirmation back when the words above it change with the same revision", async () => {
  stored = { ...first, approvers: 2 };
  show();
  await fill("500");
  expect(confirmBox().getAttribute("aria-checked")).toBe("true");

  stored = { ...first, approvers: 1 };
  await act(() => client.invalidateQueries());

  await screen.findByText("Not enough approvers");
  expect(confirmBox().getAttribute("aria-checked")).toBe("false");
});

test("saves the amount with the reviewed revision and the stored exceptions", async () => {
  show();
  await fill("500.50");
  stored = {
    ...first,
    secondApproverAmountCents: 50_050,
    source: "chosen",
    revision: "b",
  };
  fireEvent.click(saveButton());

  await screen.findByText(/Your organization chose this/);
  expect(write).toHaveBeenCalledExactlyOnceWith({
    ownershipMode: "one_approver",
    stronger: ["receipt_correction"],
    suppressed: ["metadata_update"],
    secondApproverAmountCents: 50_050,
    reason: "The board asked for this",
    confirmed: true,
    revision: "none",
  });
  expect(confirmBox().getAttribute("aria-checked")).toBe("false");
});

test("pairs what was saved with its own revision when the policy isn’t read again", async () => {
  write.mockReturnValueOnce(
    Response.json({
      ...first,
      secondApproverAmountCents: 50_000,
      revision: "b",
    }),
  );
  show();
  await fill("500");
  readFails = true;
  fireEvent.click(saveButton());

  await screen.findByText(OUT_OF_DATE);
  change(amount(), "600");
  change(screen.getByLabelText("Reason"), "The board changed its mind");
  fireEvent.click(confirmBox());
  fireEvent.click(saveButton());

  await waitFor(() =>
    expect(write).toHaveBeenLastCalledWith(
      expect.objectContaining({
        secondApproverAmountCents: 60_000,
        revision: "b",
      }),
    ),
  );
});

test("offers no amount when every change needs two people, and keeps the saved one", async () => {
  stored = { ...first, secondApproverAmountCents: 50_000 };
  show();
  await screen.findByText(/This is Core’s default/);
  change(amount(), "700");
  fireEvent.click(
    screen.getByRole("radio", { name: "Two people, every time" }),
  );

  expect(
    screen.queryByRole("textbox", { name: /second approver/i }),
  ).toBeNull();
  expect(
    screen.getByText("With this choice there is no amount to set."),
  ).toBeTruthy();

  change(screen.getByLabelText("Reason"), "The board asked for this");
  fireEvent.click(confirmBox());
  fireEvent.click(saveButton());
  await waitFor(() =>
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        ownershipMode: "separation_of_duties",
        secondApproverAmountCents: 50_000,
      }),
    ),
  );
});

test.each(["0", "-5", "12.345", "ten", "1,000", "$500"])(
  "refuses the amount %j, says why and moves focus there",
  async (value) => {
    show();
    await fill(value);
    fireEvent.click(saveButton());

    expect(
      screen.getByText(
        "Enter an amount above zero in digits only, like 1000.00, or leave this empty.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(amount());
    expect(
      screen.getByText("Correct the amount to see what it would do."),
    ).toBeTruthy();
    expect(screen.queryByText("Refunds")).toBeNull();
    expect(write).not.toHaveBeenCalled();
  },
);

test("asks for the reason and the confirmation", async () => {
  show();
  await screen.findByText(/This is Core’s default/);
  fireEvent.click(saveButton());

  expect(
    screen.getByText("Give a reason of 3 to 500 characters."),
  ).toBeTruthy();
  expect(
    screen.getByText("Confirm that you have read what this would do."),
  ).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});

test("takes the confirmation back when the policy or the choice changes", async () => {
  show();
  await fill("500");
  expect(confirmBox().getAttribute("aria-checked")).toBe("true");
  change(amount(), "600");
  expect(confirmBox().getAttribute("aria-checked")).toBe("false");

  fireEvent.click(confirmBox());
  stored = { ...first, ownershipMode: "no_approval_required", revision: "c" };
  write.mockReturnValue(
    Response.json({ error: "The policy changed." }, { status: 409 }),
  );
  fireEvent.click(saveButton());

  expect((await screen.findByText("The policy changed.")).textContent).toBe(
    "The policy changed.",
  );
  expect(screen.getByText("The policy wasn’t saved")).toBeTruthy();
  await waitFor(() =>
    expect(confirmBox().getAttribute("aria-checked")).toBe("false"),
  );
  expect(amount()).toHaveProperty("value", "600");
});

test("reads the policy again after an answer that could not be read", async () => {
  write.mockReturnValue(new Response("", { status: 502 }));
  show();
  await fill("500");
  const before = reads.mock.calls.length;
  fireEvent.click(saveButton());

  await screen.findByText("The policy may have been saved");
  await waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(before));
});

test("offers to try again when the policy cannot be read", async () => {
  readFails = true;
  show();
  await screen.findByText("The approval policy didn’t load");
  readFails = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  await expect(
    screen.findByText(/This is Core’s default/),
  ).resolves.toBeTruthy();
});

test("reads nothing for a person who may not change it", () => {
  show([]);

  expect(screen.getByText("You can’t change this policy")).toBeTruthy();
  expect(reads).not.toHaveBeenCalled();
});
