// @vitest-environment jsdom

import { useAsymForm } from "@asym/ui/components/shadcn/tanstack-form";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

function NameForm({ refusal }: { refusal: unknown }) {
  const form = useAsymForm({ defaultValues: { name: "" } });

  return (
    <form.AppForm>
      <form.AppField name="name" validators={{ onBlur: () => refusal }}>
        {(field) => <field.TextField label="Full name" />}
      </form.AppField>
    </form.AppForm>
  );
}

function ShownValueForm({ value }: { value: number | string | null }) {
  const form = useAsymForm({ defaultValues: { shown: value } });

  return (
    <form.AppForm>
      <form.AppField name="shown">
        {(field) => <field.TextField label="Shown" />}
      </form.AppField>
      <form.AppField name="shown">
        {(field) => <field.TextareaField label="Shown notes" />}
      </form.AppField>
    </form.AppForm>
  );
}

async function shownRefusal(refusal: unknown) {
  const { container } = render(<NameForm refusal={refusal} />);
  const input = container.querySelector('input[name="name"]');

  if (!(input instanceof HTMLInputElement)) {
    throw new TypeError("The name input did not render.");
  }

  fireEvent.blur(input);

  await waitFor(() =>
    expect(input.getAttribute("aria-invalid")).not.toBeNull(),
  );

  return {
    alert: screen.queryByRole("alert")?.textContent ?? null,
    invalid: input.getAttribute("aria-invalid"),
  };
}

afterEach(() => {
  cleanup();
});

describe("Asym form field refusals", () => {
  it.each<[string, unknown, string]>([
    ["a sentence", "Name is required", "Name is required"],
    ["an issue with a message", { message: "Too short" }, "Too short"],
    ...(
      [
        ["an error", "Refused", "Refused"],
        ["an error without a message", "", "Error"],
      ] as const
    ).map(([name, message, shown]): [string, Error, string] => [
      name,
      new Error(message),
      shown,
    ]),
    ["an object without a message", { code: "too_small" }, "[object Object]"],
    ["an object with a blank message", { message: "" }, "[object Object]"],
    ["a number", 42, "42"],
    ["true", true, "true"],
  ])("shows %s as the field's refusal", async (_name, refusal, shown) => {
    await expect(shownRefusal(refusal)).resolves.toEqual({
      alert: shown,
      invalid: "true",
    });
  });

  it.each([
    ["an empty sentence", ""],
    ["zero", 0],
    ["false", false],
    ["null", null],
    ["nothing", undefined],
  ])("treats %s as no refusal", async (_name, refusal) => {
    await expect(shownRefusal(refusal)).resolves.toEqual({
      alert: null,
      invalid: "false",
    });
  });

  it("shows a list of sentences as the field's refusals", async () => {
    const shown = await shownRefusal(["First", "Second"]);

    expect(shown.invalid).toBe("true");
    expect(shown.alert).toBe("FirstSecond");
  });
});

describe("Asym form text controls", () => {
  it.each([
    ["a sentence", "Kampala", "Kampala"],
    ["a number", 42, "42"],
    ["nothing", null, ""],
  ])("show %s as the control's text", (_name, value, shown) => {
    render(<ShownValueForm value={value} />);

    expect(screen.getByLabelText("Shown")).toHaveProperty("value", shown);
    expect(screen.getByLabelText("Shown notes")).toHaveProperty("value", shown);
  });
});
