// @vitest-environment jsdom

import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";

import ResetPasswordLoading from "../../../../apps/admin/app/(auth)/forgot-password/reset/loading";
import AuthGroupLoading from "../../../../apps/admin/app/(auth)/loading";
import LoginLoading from "../../../../apps/admin/app/(auth)/login/loading";

test.each([
  ["Loading Mission Control", AuthGroupLoading],
  ["Loading sign-in", LoginLoading],
  ["Loading password reset", ResetPasswordLoading],
])("the busy auth screen exposes one status named %s", (name, Loading) => {
  render(<Loading />);

  const main = screen.getByRole("main", { busy: true });
  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(within(main).getByRole("status", { name })).toBeTruthy();
});
