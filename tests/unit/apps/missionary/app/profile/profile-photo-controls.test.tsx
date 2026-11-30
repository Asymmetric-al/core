/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";

const uploads = vi.hoisted(() => ({ submitters: [] as unknown[] }));

// The upload dialog needs storage; record each uploader and render its trigger.
vi.mock("@asym/ui/components/primitives/image-upload", () => ({
  ImageUpload: ({
    children,
    uploadFile,
  }: {
    children: React.ReactNode;
    uploadFile?: unknown;
  }) => {
    uploads.submitters.push(uploadFile);
    return <>{children}</>;
  },
}));

import { initialProfile } from "../../../../../../apps/missionary/app/profile/profile-model";
import { ProfileFormColumn } from "../../../../../../apps/missionary/app/profile/profile-form-column";

afterEach(() => {
  cleanup();
  uploads.submitters = [];
});

function show(
  avatarUrl: string,
  reviewState: typeof initialProfile.reviewState = "",
) {
  render(
    <ProfileFormColumn
      profile={{ ...initialProfile, avatarUrl, reviewState }}
      validationErrors={{}}
      bioWordCount={0}
      initials="JH"
      updateProfile={vi.fn()}
      onSave={vi.fn()}
    />,
  );
}

it("offers one clear way to change the profile picture", () => {
  show("/api/media/11111111-1111-4111-8111-111111111111");
  expect(uploads.submitters).toEqual([expect.any(Function)]);
  expect(
    screen.getByRole("textbox", { name: "Public display name" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Change photo" })).toBeTruthy();
});

it("asks for a first photo when there is none", () => {
  show("");
  expect(screen.getByRole("button", { name: "Upload photo" })).toBeTruthy();
});

it.each([
  ["submitted", "Waiting for review"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["withdrawn", "Withdrawn"],
] as const)("shows the latest %s revision state", (state, label) => {
  show("", state);
  expect(screen.getByRole("status").textContent).toContain(label);
});
