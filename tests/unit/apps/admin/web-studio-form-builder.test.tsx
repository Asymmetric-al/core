// @vitest-environment jsdom

import { newPublicForm } from "@asym/lib/cms/public-form";
import type {
  FormPurpose,
  PublicFormDefinition,
} from "@asym/lib/cms/public-form";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { FormBuilder } from "../../../../apps/admin/src/cms-ui/web-studio/forms/FormBuilder";
import { loadWithLimits } from "../../../fixtures/cms-capacity";

const THANKS = randomUUID();

type OpenForm = {
  confirmationPage: string | null;
  definition: PublicFormDefinition | null;
};

const form = vi.hoisted(() => {
  const shown: OpenForm = { confirmationPage: null, definition: null };

  return shown;
});

const setValue = vi.hoisted(() => vi.fn<(value: unknown) => void>());

type ReadFields = (fields: [{ site: { value: string } }]) => string | null;

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-1382: The builder reads one value from Payload's document form. Mounting that form would need Payload's server functions and a live document.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    useField: ({ path }: { path: string }) => ({
      value: path === "definition" ? form.definition : form.confirmationPage,
      setValue,
      disabled: false,
      showError: false,
    }),
    useDocumentInfo: () => ({ data: {} }),
    useFormModified: () => false,
    useFormFields: (read: ReadFields) =>
      read([{ site: { value: "33333333-3333-4333-8333-333333333333" } }]),
    useConfig: () => ({
      config: { serverURL: "", routes: { api: "/web-studio/api" } },
    }),
  }),
);

function prepare(purpose: FormPurpose) {
  const definition = newPublicForm(purpose);

  definition.questions.push({
    id: randomUUID(),
    type: "short",
    label: "Where are you?",
    help: "",
    required: false,
  });
  form.definition = definition;
}

beforeEach(() => {
  prepare("general_inquiry");
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      Response.json({ docs: [{ id: THANKS, title: "Thank you" }] }),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setValue.mockClear();
  form.confirmationPage = null;
});

function renderBuilder(readOnly: boolean) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <FormBuilder readOnly={readOnly} />
    </QueryClientProvider>,
  );
}

async function open(name: string) {
  await act(async () => screen.getByRole("tab", { name }).click());

  return screen.getByRole("tabpanel", { name });
}

const isOff = (control: HTMLElement) =>
  control.matches(":disabled") ||
  control.getAttribute("aria-disabled") === "true";

async function pagePicker() {
  const panel = await open("Confirmation");

  return await vi.waitFor(() => {
    const picker = within(panel).getByRole("combobox");
    expect(picker.textContent).toContain("Thank you");

    return picker;
  });
}

describe("The form builder", () => {
  it("shows the profile limit for extra questions", async () => {
    const { FormQuestions } = await loadWithLimits(
      [["form.extraQuestions", 3]],
      () =>
        import("../../../../apps/admin/src/cms-ui/web-studio/forms/FormQuestions"),
    );

    render(
      <FormQuestions
        value={newPublicForm("general_inquiry")}
        change={vi.fn<() => void>()}
        disabled={false}
      />,
    );

    expect(screen.getByText(/extra questions/).textContent).toBe(
      "Up to 3 extra questions.",
    );
  });

  it.each<FormPurpose>(["general_inquiry", "resource_request"])(
    "lets people with read access open every step of a %s and change nothing",
    async (purpose) => {
      prepare(purpose);
      renderBuilder(true);

      for (const [name, text] of [
        ["Questions", "Email for our reply"],
        ["Delivery", "Where the messages go"],
        ["Confirmation", "Message after sending"],
        ["Review", "People answer these questions."],
        ["Purpose", "What is this form for?"],
      ] as const) {
        const panel = await open(name);

        expect(within(panel).getAllByText(text, { exact: false })).not.toEqual(
          [],
        );

        const controls = [
          ...within(panel).queryAllByRole("button"),
          ...within(panel).queryAllByRole("textbox"),
          ...within(panel).queryAllByRole("checkbox"),
          ...within(panel).queryAllByRole("combobox"),
        ];

        expect(
          controls.filter((control) => !isOff(control)),
          name,
        ).toEqual([]);
      }

      expect(setValue).not.toHaveBeenCalled();
    },
  );

  it("shows the page after sending as fixed to people with read access and as a choice to editors", async () => {
    form.confirmationPage = THANKS;
    renderBuilder(true);
    const fixed = await pagePicker();
    expect(fixed.hasAttribute("data-disabled")).toBe(true);
    cleanup();

    renderBuilder(false);
    const picker = await pagePicker();
    expect(picker.hasAttribute("data-disabled")).toBe(false);
    expect(isOff(picker)).toBe(false);
  });

  it("keeps every step usable for people who may edit", async () => {
    prepare("resource_request");
    renderBuilder(false);

    const questions = await open("Questions");
    const boxes = within(questions).getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(boxes.filter(isOff)).toEqual([]);

    await act(async () =>
      within(questions).getByRole("button", { name: "Short text" }).click(),
    );
    expect(setValue).toHaveBeenCalledOnce();
  });

  it("says on the last step where people go after sending", async () => {
    renderBuilder(false);
    const staying = await open("Review");
    expect(staying.textContent).toContain(
      "After sending, people will see “Thank you for getting in touch.”",
    );
    expect(staying.textContent).not.toContain("page “");
    cleanup();

    form.confirmationPage = THANKS;
    renderBuilder(false);
    const review = await open("Review");
    await vi.waitFor(() =>
      expect(review.textContent).toContain("the page “Thank you”"),
    );
  });

  it("finds the page after sending beyond the first hundred pages", async () => {
    const asked: string[] = [];

    vi.stubGlobal("fetch", (address: string) => {
      const query = new URL(address, "https://admin.example.org").searchParams;
      const last = query.get("page") === "2";

      asked.push(`${query.get("page")} of ${query.get("limit")}`);

      return Promise.resolve(
        Response.json({
          docs: [
            last
              ? { id: THANKS, title: "Thank you" }
              : { id: randomUUID(), title: "Another page" },
          ],
          hasNextPage: !last,
        }),
      );
    });
    form.confirmationPage = THANKS;
    renderBuilder(false);

    const review = await open("Review");

    await vi.waitFor(() =>
      expect(review.textContent).toContain("the page “Thank you”"),
    );
    expect(new Set(asked)).toEqual(new Set(["1 of 100", "2 of 100"]));
  });

  it("says on the last step when the page after sending couldn't be checked", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(null, { status: 503 })),
    );
    form.confirmationPage = THANKS;
    renderBuilder(false);
    const review = await open("Review");
    await vi.waitFor(() =>
      expect(review.textContent).toContain(
        "Then they go to another page, which couldn’t be checked.",
      ),
    );
  });
});
