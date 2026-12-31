// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";

import ExpensesPage from "../../../../../apps/admin/app/(app)/settings/expenses/page-client";
import {
  ENTITY,
  RIGHTS,
  SECOND,
  THIRD,
  button,
  expensesPage,
  off,
} from "./settings-expenses-harness";

const { page, reads, show } = expensesPage();

test("asks which legal entity first when there are several, and shows nothing of either before", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  page.stored = { legalEntities, setup: null };
  show();
  const entity = await screen.findByRole("combobox", { name: "Legal entity" });
  expect(screen.queryByText("Off.")).toBeNull();
  page.stored = { legalEntities, setup: { ...off, legalEntityId: SECOND } };
  fireEvent.click(entity);
  const option = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  expect(reads).toHaveBeenLastCalledWith(
    `/api/admin/field-accounts/expense-program?legalEntityId=${SECOND}`,
  );
});

test("keeps the legal entity chooser when the chosen entity can’t be read, so staff can pick another", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  page.stored = { legalEntities, setup: null };
  show();

  const entity = await screen.findByRole("combobox", { name: "Legal entity" });

  page.readFails = true;
  fireEvent.click(entity);
  const second = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(second, { pointerType: "mouse" });
  fireEvent.click(second);
  await expect(
    screen.findByText("The setup didn’t load"),
  ).resolves.toBeTruthy();

  const keptEntity = screen.getByRole("combobox", { name: "Legal entity" });

  page.readFails = false;
  page.stored = { legalEntities, setup: { ...off, legalEntityId: ENTITY } };
  fireEvent.click(keptEntity);
  const first = await screen.findByRole("option", { name: "Quiet Org Inc." });
  fireEvent.pointerDown(first, { pointerType: "mouse" });
  fireEvent.click(first);
  await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  expect(reads).toHaveBeenLastCalledWith(
    `/api/admin/field-accounts/expense-program?legalEntityId=${ENTITY}`,
  );
});

test.each([403, 404])(
  "clears the kept legal entity list when reading the chosen entity is refused (%s)",
  async (status) => {
    const legalEntities = [
      { id: ENTITY, name: "Quiet Org Inc." },
      { id: SECOND, name: "Second Inc." },
    ];

    page.stored = { legalEntities, setup: null };
    show();

    const entity = await screen.findByRole("combobox", {
      name: "Legal entity",
    });

    page.denied = status;
    fireEvent.click(entity);
    const second = await screen.findByRole("option", { name: "Second Inc." });
    fireEvent.pointerDown(second, { pointerType: "mouse" });
    fireEvent.click(second);
    await expect(
      screen.findByText(/Expenses weren’t found\./u),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Legal entity" })).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /Quiet Org Inc\.|Second Inc\./u,
    );
  },
);

test.each([403, 404])(
  "after a single-entity refusal (%s), Try again returns to the chooser, moves focus there, and opens another entity",
  async (status) => {
    const initial = [
      { id: ENTITY, name: "Quiet Org Inc." },
      { id: SECOND, name: "Second Inc." },
      { id: THIRD, name: "Third Inc." },
    ];

    const remaining = [
      { id: ENTITY, name: "Quiet Org Inc." },
      { id: THIRD, name: "Third Inc." },
    ];

    let refusedSecond = false;

    page.onRead = (url) => {
      if (url.endsWith(`legalEntityId=${SECOND}`)) {
        return Response.json({ error: "Expenses weren’t found." }, { status });
      }

      if (url.endsWith(`legalEntityId=${ENTITY}`)) {
        return Response.json({
          legalEntities: remaining,
          setup: { ...off, legalEntityId: ENTITY },
        });
      }

      return Response.json({
        legalEntities: refusedSecond ? remaining : initial,
        setup: null,
      });
    };

    show(<ExpensesPage />, RIGHTS, 60_000);

    const entity = await screen.findByRole("combobox", {
      name: "Legal entity",
    });

    refusedSecond = true;
    fireEvent.click(entity);
    const second = await screen.findByRole("option", { name: "Second Inc." });
    fireEvent.pointerDown(second, { pointerType: "mouse" });
    fireEvent.click(second);
    await expect(
      screen.findByText(/Expenses weren’t found\./u),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Legal entity" })).toBeNull();

    const tryAgain = button("Try again");
    tryAgain.focus();
    expect(document.activeElement).toBe(tryAgain);
    fireEvent.click(tryAgain);

    const chooser = await screen.findByRole("combobox", {
      name: "Legal entity",
    });

    await waitFor(() => expect(document.activeElement).toBe(chooser));
    expect(reads).toHaveBeenLastCalledWith(
      "/api/admin/field-accounts/expense-program",
    );

    fireEvent.click(chooser);
    expect(screen.queryByRole("option", { name: "Second Inc." })).toBeNull();
    const first = await screen.findByRole("option", { name: "Quiet Org Inc." });
    fireEvent.pointerDown(first, { pointerType: "mouse" });
    fireEvent.click(first);
    await expect(screen.findByText("Off.")).resolves.toBeTruthy();
    expect(reads).toHaveBeenLastCalledWith(
      `/api/admin/field-accounts/expense-program?legalEntityId=${ENTITY}`,
    );
  },
);

test("after a single-entity refusal leaves one entity, Try again opens it directly and moves focus to the setup", async () => {
  const initial = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  let refusedSecond = false;

  page.onRead = (url) => {
    if (url.endsWith(`legalEntityId=${SECOND}`)) {
      return Response.json(
        { error: "Expenses weren’t found." },
        { status: 404 },
      );
    }

    return Response.json(
      refusedSecond
        ? {
            legalEntities: [{ id: ENTITY, name: "Quiet Org Inc." }],
            setup: { ...off, legalEntityId: ENTITY },
          }
        : { legalEntities: initial, setup: null },
    );
  };

  show(<ExpensesPage />, RIGHTS, 60_000);

  const entity = await screen.findByRole("combobox", { name: "Legal entity" });
  refusedSecond = true;
  fireEvent.click(entity);
  const second = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(second, { pointerType: "mouse" });
  fireEvent.click(second);
  await screen.findByText(/Expenses weren’t found\./u);

  const tryAgain = button("Try again");
  tryAgain.focus();
  fireEvent.click(tryAgain);

  await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Legal entity" })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Now" }),
    ),
  );
});

test("after a refusal when the retry is also refused, Try again reads without a choice and moves focus to the error", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  page.stored = { legalEntities, setup: null };
  show(<ExpensesPage />, RIGHTS, 60_000);

  const entity = await screen.findByRole("combobox", { name: "Legal entity" });
  page.denied = 404;
  fireEvent.click(entity);
  const second = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(second, { pointerType: "mouse" });
  fireEvent.click(second);
  await screen.findByText(/Expenses weren’t found\./u);

  const tryAgain = button("Try again");
  tryAgain.focus();
  fireEvent.click(tryAgain);

  await waitFor(() =>
    expect(reads).toHaveBeenLastCalledWith(
      "/api/admin/field-accounts/expense-program",
    ),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("alert")),
  );
});

test("keeps the chosen legal entity on Try again after a transient failure and moves focus when it loads", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  page.stored = { legalEntities, setup: null };
  show();

  const entity = await screen.findByRole("combobox", { name: "Legal entity" });
  page.readFails = true;
  fireEvent.click(entity);
  const second = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(second, { pointerType: "mouse" });
  fireEvent.click(second);
  await screen.findByText("The setup didn’t load");

  page.readFails = false;
  page.stored = { legalEntities, setup: { ...off, legalEntityId: SECOND } };
  const tryAgain = button("Try again");
  tryAgain.focus();
  fireEvent.click(tryAgain);

  await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  expect(reads).toHaveBeenLastCalledWith(
    `/api/admin/field-accounts/expense-program?legalEntityId=${SECOND}`,
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Now" }),
    ),
  );
});

test("without a chosen entity, Try again after a refusal reads again and moves focus to the chooser", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  page.denied = 403;
  show();
  await screen.findByText(/Expenses weren’t found\./u);

  page.denied = null;
  page.stored = { legalEntities, setup: null };
  const tryAgain = button("Try again");
  tryAgain.focus();
  fireEvent.click(tryAgain);

  const chooser = await screen.findByRole("combobox", { name: "Legal entity" });
  await waitFor(() => expect(document.activeElement).toBe(chooser));
  expect(reads).toHaveBeenCalledTimes(2);
  expect(reads).toHaveBeenLastCalledWith(
    "/api/admin/field-accounts/expense-program",
  );
});
