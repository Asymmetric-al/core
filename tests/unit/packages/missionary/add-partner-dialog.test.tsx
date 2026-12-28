// @vitest-environment jsdom

import { Button } from "@asym/ui/components/shadcn/button";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React, { useState } from "react";
import { toast } from "sonner";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { AddPartnerDialog } from "../../../../packages/missionary/components/add-partner-dialog";

const boundary = {
  fetch: vi.fn<typeof fetch>(),
  get success() {
    return vi.mocked(toast.success);
  },
  get error() {
    return vi.mocked(toast.error);
  },
};

const failures: unknown[] = [];

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOT_ADDED = [
  "The partner wasn't added.",
  {
    description:
      "Something went wrong on our side, so nothing was saved. Your details are still in the form.",
  },
] as const;

const UNCONFIRMED = [
  "We couldn't confirm the partner was added.",
  {
    description:
      "Check your connection, then press Add Partner again with the same details. The partner won't be added twice.",
  },
] as const;

function answer(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: { "content-type": "application/json" },
  });
}

const ADDED = { donorId: "d-1", partyId: "p-1", duplicate: false };

function sent(call: number) {
  const request = boundary.fetch.mock.calls[call];
  assert.isDefined(request);
  const [path, init] = request;
  assert.isDefined(init);
  const body: unknown = JSON.parse(z.string().parse(init.body));
  const headers = new Headers(init.headers);

  return {
    path,
    method: init.method,
    key: headers.get("Idempotency-Key"),
    body,
  };
}

function ControlledDialog({ onChange }: { onChange: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);

  return (
    <AddPartnerDialog
      open={open}
      onOpenChange={(next) => {
        onChange(next);
        setOpen(next);
      }}
      trigger={<Button>Open partner</Button>}
    />
  );
}

async function openDialog(trigger = "Open partner") {
  fireEvent.click(screen.getByRole("button", { name: trigger }));

  return await screen.findByRole("dialog", { name: "Add partner" });
}

function expectedGiving() {
  return screen.getByRole("combobox", { name: "Expected giving frequency" });
}

function expectedGivingShown() {
  return expectedGiving().querySelector('[data-slot="select-value"]')
    ?.textContent;
}

async function chooseExpectedGiving(label: string) {
  fireEvent.click(expectedGiving());
  const option = await screen.findByRole("option", { name: label });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await waitFor(() => expect(expectedGivingShown()).toBe(label));
}

async function choosePartner(label: string) {
  const kind = screen.getByRole("combobox", { name: "Who is this partner?" });
  expect(kind.textContent).toContain("Choose one");
  fireEvent.click(kind);
  const option = await screen.findByRole("option", { name: label });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await waitFor(() => expect(kind.textContent).toContain(label));
}

async function fillValidFields(name = "Fixture partner", choice = "Person") {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Location"), {
    target: { value: "Fixture location" },
  });
  await chooseExpectedGiving("Monthly");
  await choosePartner(choice);
}

async function submit() {
  const button = screen.getByRole("button", {
    name: "Add Partner",
  });

  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
}

describe("AddPartnerDialog public form behavior", () => {
  beforeEach(() => {
    boundary.fetch.mockReset().mockImplementation(async () => {
      throw new Error("Unexpected partner submission");
    });
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        try {
          assert.equal(input, "/api/missionary/donors");
          assert.equal(init?.method, "POST");

          return await boundary.fetch(input, init);
        } catch (error) {
          failures.push(error);
          throw error;
        }
      },
    );
    vi.spyOn(toast, "success");
    vi.spyOn(toast, "error");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    assert.deepEqual(failures.splice(0), []);
  });

  it.each(["cancel", "escape", "close"] as const)(
    "resets the uncontrolled form after %s and allows reopening",
    async (action) => {
      render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
      const dialog = await openDialog();
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Unsaved partner" },
      });

      if (action === "escape") {
        fireEvent.keyDown(dialog, { key: "Escape" });
      } else {
        fireEvent.click(
          screen.getByRole("button", {
            name: action === "close" ? "Close" : "Cancel",
          }),
        );
      }

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await openDialog();
      expect(screen.getByLabelText("Name")).toHaveProperty("value", "");
      expect(boundary.fetch).not.toHaveBeenCalled();
    },
  );

  it("honors controlled open changes through the existing trigger and cancel action", async () => {
    const changes = vi.fn<() => void>();
    render(<ControlledDialog onChange={changes} />);
    await openDialog();
    expect(changes).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(changes).toHaveBeenLastCalledWith(false);
  });

  it("keeps invalid fields out of the command and exposes associated errors", async () => {
    render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
    await openDialog();
    const name = screen.getByLabelText("Name");
    const location = screen.getByLabelText("Location");
    fireEvent.change(name, { target: { value: "X" } });
    fireEvent.blur(name);
    fireEvent.change(location, { target: { value: "L" } });
    fireEvent.blur(location);
    await screen.findByText("Name must be at least 2 characters");
    await screen.findByText("Location is required");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    const errorId = name.getAttribute("aria-errormessage");
    assert.isNotNull(errorId);
    expect(document.querySelector(`[id="${errorId}"]`)).not.toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Add Partner" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(boundary.fetch).not.toHaveBeenCalled();
  });

  it("asks for no e-mail and promises no staff action (fix round F1 rules 2 and 8; red: an Email field)", async () => {
    render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
    const dialog = await openDialog();
    expect(within(dialog).queryByLabelText(/e-?mail/i)).toBeNull();
    expect(dialog.textContent ?? "").not.toMatch(/e-?mail|staff|admin|office/i);

    const kind = within(dialog).getByRole("combobox", {
      name: "Who is this partner?",
    });

    const help = kind.getAttribute("aria-describedby");
    assert.isNotNull(help);
    expect(document.querySelector(`[id="${help}"]`)?.textContent).toBe(
      "For a couple or family, choose “I don't know yet”.",
    );
  });

  it("cannot send the form with the partner question unanswered", async () => {
    render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
    const dialog = await openDialog();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Partner Pat" },
    });
    fireEvent.change(screen.getByLabelText("Location"), {
      target: { value: "Denver" },
    });
    await chooseExpectedGiving("Monthly");
    const save = within(dialog).getByRole("button", { name: "Add Partner" });
    expect(save.hasAttribute("disabled")).toBe(false);
    save.focus();
    expect(document.activeElement).toBe(save);
    fireEvent.click(save);
    const error = await screen.findByText("Choose who this partner is");
    const kind = screen.getByRole("combobox", { name: "Who is this partner?" });
    expect(error.closest('[role="alert"]')).not.toBeNull();
    expect(kind.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.querySelector(`[id="${kind.getAttribute("aria-errormessage")}"]`)
        ?.textContent,
    ).toContain(error.textContent);
    await waitFor(() => expect(document.activeElement).toBe(kind));
    expect(boundary.fetch).not.toHaveBeenCalled();
  });

  it("starts with no expected frequency, says it is the missionary's expectation and not a gift, and adds nobody until one is chosen (FR-99; red: Monthly already filled in)", async () => {
    render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
    const dialog = await openDialog();
    expect(expectedGivingShown()).toBe("Choose one");
    expect(dialog.textContent).not.toMatch(/monthly/iu);

    const help = expectedGiving().getAttribute("aria-describedby");
    assert.isNotNull(help);
    expect(document.querySelector(`[id="${help}"]`)?.textContent).toBe(
      "What you expect from this partner. It doesn’t set up a recurring gift.",
    );

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Unasked partner" },
    });
    fireEvent.change(screen.getByLabelText("Location"), {
      target: { value: "Fixture location" },
    });
    await choosePartner("Church");
    const form = dialog.querySelector("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    await screen.findByText("Choose how often you expect this partner to give");
    expect(expectedGiving().getAttribute("aria-invalid")).toBe("true");
    expect(boundary.fetch).not.toHaveBeenCalled();
  });

  it("lets a missionary who doesn't know say so, in the one value the command keeps for it (FR-99)", async () => {
    render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
    await openDialog();
    await fillValidFields("Unknown habits partner", "I don't know yet");
    await chooseExpectedGiving("Irregular or not known");
    boundary.fetch.mockResolvedValueOnce(answer(201, ADDED));
    await submit();
    await waitFor(() => expect(boundary.fetch).toHaveBeenCalledOnce());
    expect(sent(0).body).toMatchObject({
      frequency: "Irregular",
      type: "Individual",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openDialog();
    expect(expectedGivingShown()).toBe("Choose one");
  });

  it("sends the partner to the workspace's Add Partner command through the own-API wrapper, with a submission key and no e-mail, owner, tenant, status or score; never the browser's table client (AL-2678 WP5 rest; fix round F1)", async () => {
    render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
    await openDialog();
    await fillValidFields("Command partner");
    boundary.fetch.mockResolvedValueOnce(answer(201, ADDED));
    await submit();
    await waitFor(() => expect(boundary.fetch).toHaveBeenCalledOnce());
    const call = sent(0);
    expect(call.path).toBe("/api/missionary/donors");
    expect(call.method).toBe("POST");
    expect(boundary.fetch.mock.calls[0]?.[1]).toMatchObject({
      cache: "no-store",
      credentials: "same-origin",
    });
    expect(call.key).toMatch(KEY);
    expect(call.body).toEqual({
      name: "Command partner",
      phone: null,
      type: "Person",
      frequency: "Monthly",
      location: "Fixture location",
    });
    await waitFor(() =>
      expect(boundary.success).toHaveBeenCalledWith(
        "Partner added successfully",
      ),
    );
  });

  it("preserves entered values and reports a refused command without success, in plain words", async () => {
    boundary.fetch.mockResolvedValueOnce(
      answer(403, { error: "tenant_guard: only a missionary assignment" }),
    );

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const onSuccess = vi.fn<() => void>();
    render(
      <AddPartnerDialog
        onSuccess={onSuccess}
        trigger={<Button>Open partner</Button>}
      />,
    );
    await openDialog();
    await fillValidFields("Refused partner");
    await submit();
    await waitFor(() =>
      expect(boundary.error).toHaveBeenCalledWith(...NOT_ADDED),
    );
    expect(JSON.stringify(boundary.error.mock.calls)).not.toMatch(
      /tenant_guard|missionary assignment/,
    );
    expect(screen.getByLabelText("Name")).toHaveProperty(
      "value",
      "Refused partner",
    );
    expect(onSuccess).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledOnce();
  });

  it("a true key conflict says the form was already used for a different partner and to press Add Partner again; the next press is a new submission (fix round F1 rules 5 and 6; red: the generic words, the same key)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    boundary.fetch
      .mockResolvedValueOnce(
        answer(409, {
          error:
            "This form was already used for a different partner. Press Add Partner again.",
        }),
      )
      .mockResolvedValueOnce(answer(201, ADDED));
    render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
    await openDialog();
    await fillValidFields("Conflict partner");
    await submit();
    await waitFor(() =>
      expect(boundary.error).toHaveBeenCalledWith(
        "This form was already used for a different partner.",
        { description: "Press Add Partner again." },
      ),
    );
    await submit();
    await waitFor(() => expect(boundary.fetch).toHaveBeenCalledTimes(2));
    expect(sent(1).key).not.toBe(sent(0).key);
  });

  it("hands a not-set-up answer to the page, with no toast; under the page's notice the dialog is gone, and when the page comes back the details are still in the form (WP7 1d, issue 2835 item 2; pull request 2884 F5: the dialog no longer closes itself, the page hides it)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    boundary.fetch.mockResolvedValueOnce(
      answer(409, {
        error:
          "Your sign-in isn’t connected to a worker record in this organization yet.",
        code: "WORKER_RECORD_NOT_SET_UP",
      }),
    );
    const onNotSetUp = vi.fn();

    function Page() {
      const [open, setOpen] = React.useState(false);
      const [notSetUp, setNotSetUp] = React.useState(false);

      return (
        <>
          <button type="button" onClick={() => setNotSetUp(false)}>
            Repair
          </button>
          <AddPartnerDialog
            open={open && !notSetUp}
            onOpenChange={setOpen}
            onNotSetUp={() => {
              onNotSetUp();
              setNotSetUp(true);
            }}
            trigger={<Button>Open partner</Button>}
          />
        </>
      );
    }

    render(<Page />);
    await openDialog();
    await fillValidFields("Unconnected partner");
    await submit();
    await waitFor(() => expect(onNotSetUp).toHaveBeenCalledOnce());
    expect(boundary.error).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Repair" }));
    await screen.findByRole("dialog");
    expect(screen.getByLabelText("Name")).toHaveProperty(
      "value",
      "Unconnected partner",
    );
  });

  it("after a lost answer the other button, given the same partner, sends the same submission key, so the server answers the partner it stored; a later new partner gets a new key (AL-2678 WP5 rest, brief section 4)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const lostAnswer = new TypeError("Failed to fetch");
    boundary.fetch
      .mockRejectedValueOnce(lostAnswer)
      .mockResolvedValueOnce(answer(200, { ...ADDED, duplicate: true }))
      .mockResolvedValueOnce(answer(201, ADDED));
    const onSuccess = vi.fn<() => void>();
    render(
      <>
        <AddPartnerDialog
          onSuccess={onSuccess}
          trigger={<Button>Header add</Button>}
        />
        <AddPartnerDialog
          onSuccess={onSuccess}
          trigger={<Button>Empty state add</Button>}
        />
      </>,
    );
    await openDialog("Header add");
    await fillValidFields("Lost answer partner");
    await submit();
    await waitFor(() =>
      expect(boundary.error).toHaveBeenCalledWith(...UNCONFIRMED),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const dialog = await openDialog("Empty state add");
    await fillValidFields("Lost answer  partner ");
    await submit();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
    expect(sent(1).key).toBe(sent(0).key);
    expect(within(dialog).queryByRole("alert")).toBeNull();

    await openDialog("Header add");
    await fillValidFields("Lost answer partner");
    await submit();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(2));
    expect(failures.splice(0)).toEqual([lostAnswer]);
    expect(sent(2).key).toMatch(KEY);
    expect(sent(2).key).not.toBe(sent(0).key);
  });

  it("exposes the pending action, prevents duplicate submission, and resets after one success", async () => {
    let resolveSend!: (value: Response) => void;
    boundary.fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSend = resolve;
        }),
    );
    const onSuccess = vi.fn<() => void>();
    render(
      <AddPartnerDialog
        onSuccess={onSuccess}
        trigger={<Button>Open partner</Button>}
      />,
    );
    await openDialog();
    await fillValidFields("Pending partner");
    await submit();

    const pending = await screen.findByRole("button", {
      name: "Adding partner",
    });

    expect(pending.getAttribute("aria-busy")).toBe("true");
    expect(pending.hasAttribute("disabled")).toBe(true);
    fireEvent.click(pending);
    expect(boundary.fetch).toHaveBeenCalledOnce();
    await act(async () => {
      resolveSend(answer(201, ADDED));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(boundary.success).toHaveBeenCalledWith("Partner added successfully");
    await openDialog();
    expect(screen.getByLabelText("Name")).toHaveProperty("value", "");
  });

  it("parks focus on the form while adding, then returns it to Add Partner on failure", async () => {
    let resolveSend!: (value: Response) => void;
    boundary.fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSend = resolve;
        }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
    const dialog = await openDialog();
    await fillValidFields("Focus partner");

    const save = screen.getByRole("button", {
      name: "Add Partner",
    });

    await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
    save.focus();
    fireEvent.click(save);
    await screen.findByRole("button", { name: "Adding partner" });
    const form = dialog.querySelector("form");
    expect(document.activeElement).toBe(form);
    expect(form?.tabIndex).toBe(-1);
    await act(async () => {
      resolveSend(answer(500, { error: "Failed to add partner" }));
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add Partner" }),
      ),
    );
  });

  it("moves focus to the first invalid field when validation stops the save", async () => {
    render(<AddPartnerDialog trigger={<Button>Open partner</Button>} />);
    await openDialog();

    const save = screen.getByRole("button", {
      name: "Add Partner",
    });

    expect(save.hasAttribute("disabled")).toBe(false);
    save.focus();
    expect(document.activeElement).toBe(save);
    fireEvent.click(save);
    await screen.findByText("Name must be at least 2 characters");
    expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe(
      "true",
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Name")),
    );
    expect(boundary.fetch).not.toHaveBeenCalled();
  });
});
