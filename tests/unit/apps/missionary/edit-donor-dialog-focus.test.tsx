// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { assert, beforeEach, afterEach, expect, test, vi } from "vitest";

import { EditDonorDialog } from "../../../../apps/missionary/app/donors/edit-donor-dialog";

import { z } from "zod";

const transport =
  vi.fn<(path: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal("fetch", transport);
});

async function patch([path, init]: [string, RequestInit]) {
  expect(path).toMatch(/^\/api\/missionary\/donors\/[^/]+$/);
  expect(init.method).toBe("PATCH");

  return z
    .looseObject({ name: z.string().optional() })
    .parse(await new Response(init.body).json());
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  transport.mockReset();
  vi.unstubAllGlobals();
});

const donor = {
  id: "donor-1",
  name: "Avery Stone",
  email: "avery@example.test",
};

/** Opens the dialog and waits for its first field to take focus. */
async function openDialog(source: typeof donor) {
  render(
    <EditDonorDialog donor={source} open onOpenChange={vi.fn<() => void>()} />,
  );
  const name = screen.getByLabelText("Full name");
  await waitFor(() => expect(document.activeElement).toBe(name));
}

function pressSave() {
  const save = screen.getByRole("button", { name: "Save Changes" });
  save.focus();
  fireEvent.click(save);

  return save;
}

test("parks focus on the form while saving, then returns it to Save on failure", async () => {
  let finish!: (value: { ok: false; error: string }) => void;
  transport.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = (body) => resolve(Response.json(body, { status: 500 }));
    }),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
  await openDialog(donor);
  fireEvent.change(screen.getByLabelText("Full name"), {
    target: { value: "Avery Stone-Lee" },
  });
  pressSave();
  await screen.findByRole("button", { name: "Saving…" });
  const form = screen.getByRole("dialog").querySelector("form");
  expect(document.activeElement).toBe(form);
  expect(form?.tabIndex).toBe(-1);
  await act(async () => {
    finish({ ok: false, error: "Fixture rejected update" });
  });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Save Changes" }),
    ),
  );
});

function Page() {
  const [open, setOpen] = useState(true);
  const [notSetUp, setNotSetUp] = useState(false);

  return (
    <>
      <p data-testid="page-notice">{notSetUp ? "not set up" : ""}</p>
      <button type="button" onClick={() => setNotSetUp(false)}>
        Repair
      </button>
      <button type="button" onClick={() => setOpen(true)}>
        Edit partner
      </button>
      <EditDonorDialog
        donor={donor}
        open={open && !notSetUp}
        onOpenChange={setOpen}
        onNotSetUp={() => setNotSetUp(true)}
      />
    </>
  );
}

test("2884 F5: a save refused as not set up hands the answer to the page with no toast; under the notice the dialog is gone, and when the page comes back it shows what was typed; only Cancel resets it (red: the dialog closed itself and reset on opening)", async () => {
  const { toast } = await import("sonner");
  const beforeSave = toast.getHistory().length;
  transport.mockResolvedValueOnce(
    Response.json(
      {
        ok: false,
        error:
          "Your sign-in isn’t connected to a worker record in this organization yet.",
        status: 409,
        code: "WORKER_RECORD_NOT_SET_UP",
      },
      { status: 409 },
    ),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(<Page />);
  fireEvent.change(screen.getByLabelText("Full name"), {
    target: { value: "Avery Stone-Lee" },
  });
  pressSave();
  await waitFor(() =>
    expect(screen.getByTestId("page-notice").textContent).toBe("not set up"),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(toast.getHistory().slice(beforeSave)).not.toContainEqual(
    expect.objectContaining({ type: "error" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Repair" }));
  await screen.findByRole("dialog");
  expect(screen.getByLabelText("Full name")).toHaveProperty(
    "value",
    "Avery Stone-Lee",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Edit partner" }));
  await screen.findByRole("dialog");
  expect(screen.getByLabelText("Full name")).toHaveProperty(
    "value",
    "Avery Stone",
  );
});

test("moves focus to the first invalid field when validation stops the save (fix round F17: the e-mail is no longer a field, so an empty name is the invalid one)", async () => {
  await openDialog(donor);
  const name = screen.getByLabelText("Full name");
  fireEvent.change(name, { target: { value: "" } });
  pressSave();
  await waitFor(() => expect(document.activeElement).toBe(name));
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(transport).not.toHaveBeenCalled();
});

test("saves a change of name alone for a partner with no e-mail, with no e-mail field and no e-mail in what it sends (fix round F17 case 4; red: the required e-mail stops the save)", async () => {
  transport.mockResolvedValueOnce(Response.json({ ok: true }));
  await openDialog({ ...donor, email: "" });
  expect(screen.queryByLabelText("Email")).toBeNull();
  fireEvent.change(screen.getByLabelText("Full name"), {
    target: { value: "Avery Stone Jr" },
  });
  pressSave();
  await waitFor(() => expect(transport).toHaveBeenCalledOnce());

  const [call] = transport.mock.calls;
  assert.isDefined(call);
  const value = await patch(call);

  expect(value.name).toBe("Avery Stone Jr");
  expect(value).not.toHaveProperty("email");
});

test("closes without a request when Save is pressed with nothing changed (audit 3 H2: a save sends only what changed)", async () => {
  const onOpenChange = vi.fn<() => void>();
  render(<EditDonorDialog donor={donor} open onOpenChange={onOpenChange} />);
  pressSave();
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(transport).not.toHaveBeenCalled();
});

test("sends only the changed field, never the address it did not touch (audit 3 H2)", async () => {
  transport.mockResolvedValueOnce(Response.json({ ok: true }));

  const partner = {
    ...donor,
    phone: "+1-416-555-0100",
    address: { street: "100 King St W", city: "Toronto", zip: "M5X 1A9" },
  };

  render(
    <EditDonorDialog donor={partner} open onOpenChange={vi.fn<() => void>()} />,
  );
  fireEvent.change(screen.getByLabelText("Primary phone"), {
    target: { value: "+1-416-555-0199" },
  });
  pressSave();
  await waitFor(() => expect(transport).toHaveBeenCalledOnce());

  const [call] = transport.mock.calls;
  assert.isDefined(call);
  const value = await patch(call);

  expect(value).toEqual({ phone: "+1-416-555-0199" });
});

test("offers inputs only for the fields the manifest lets a missionary edit: no type, status, title, notes or address parts (audit C1 F1, D-16)", async () => {
  await openDialog(donor);

  for (const label of [
    "Full name",
    "Primary phone",
    "Mobile / Text",
    "Work phone",
    "Website",
    "Display Location (e.g. Denver, CO)",
    "Organization",
    "Spouse",
    "Birthday",
    "Anniversary",
  ]) {
    expect(screen.getByLabelText(label), label).toBeTruthy();
  }

  for (const label of [
    "Type",
    "Status",
    "Title / Role",
    "Internal notes",
    "Street address",
    "Apt, Suite, etc.",
    "City",
    "State",
    "ZIP",
  ]) {
    expect(screen.queryByLabelText(label), label).toBeNull();
  }
});

function StalePartnerPage({
  source,
}: {
  source: typeof donor & { phone: string };
}) {
  const [open, setOpen] = useState(true);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Edit partner
      </button>
      <EditDonorDialog donor={source} open={open} onOpenChange={setOpen} />
    </>
  );
}

test("Audit C1 F8.1: before the refresh after a save lands, the dialog compares with the saved values, so setting a field back is sent and Cancel shows the saved value", async () => {
  transport.mockImplementation(async () => Response.json({ ok: true }));

  const { rerender } = render(
    <StalePartnerPage source={{ ...donor, phone: "+1-416-555-0100" }} />,
  );

  const phone = () => {
    const input = screen.getByLabelText("Primary phone");
    assert.instanceOf(input, HTMLInputElement);

    return input;
  };

  const reopen = async () => {
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Edit partner" }));
    await screen.findByRole("dialog");
  };

  fireEvent.change(phone(), { target: { value: "+1-416-555-0199" } });
  pressSave();
  await reopen();
  expect(phone().value).toBe("+1-416-555-0199");

  fireEvent.change(phone(), { target: { value: "+1-416-555-0123" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await reopen();
  expect(phone().value).toBe("+1-416-555-0199");

  fireEvent.change(phone(), { target: { value: "+1-416-555-0100" } });
  pressSave();
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
  await expect(Promise.all(transport.mock.calls.map(patch))).resolves.toEqual([
    { phone: "+1-416-555-0199" },
    { phone: "+1-416-555-0100" },
  ]);

  rerender(
    <StalePartnerPage source={{ ...donor, phone: "+1-416-555-0150" }} />,
  );
  await reopen();
  expect(phone().value).toBe("+1-416-555-0150");
});
