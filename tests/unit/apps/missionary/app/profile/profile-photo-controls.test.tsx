/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  extra: {
    revisionId?: string;
    bio?: string;
    ministryFocus?: string;
    onWithdraw?: () => void;
    onSubmitPublicProfile?: () => void;
    isWithdrawing?: boolean;
  } = {},
) {
  render(
    <ProfileFormColumn
      profile={{
        ...initialProfile,
        avatarUrl,
        reviewState,
        revisionId: extra.revisionId ?? "",
        bio: extra.bio ?? "",
        ministryFocus: extra.ministryFocus ?? "",
      }}
      validationErrors={{}}
      bioWordCount={0}
      initials="JH"
      updateProfile={vi.fn()}
      onSave={vi.fn()}
      onSubmitPublicProfile={extra.onSubmitPublicProfile}
      onWithdraw={extra.onWithdraw}
      isWithdrawing={extra.isWithdrawing}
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

it.each(["submitted", "approved"] as const)(
  "offers a withdraw control for a %s revision and calls onWithdraw",
  (state) => {
    const onWithdraw = vi.fn();
    show("", state, {
      revisionId: "50000000-0000-4000-8000-000000000001",
      onWithdraw,
    });
    const button = screen.getByRole("button", { name: "Withdraw revision" });
    fireEvent.click(button);
    expect(onWithdraw).toHaveBeenCalledTimes(1);
  },
);

it.each(["rejected", "withdrawn", ""] as const)(
  "omits the withdraw control for a %s revision",
  (state) => {
    show("", state, {
      revisionId: "50000000-0000-4000-8000-000000000001",
      onWithdraw: vi.fn(),
    });
    expect(
      screen.queryByRole("button", { name: "Withdraw revision" }),
    ).toBeNull();
  },
);

it("offers an explicit Submit for review control when withdrawn or rejected", () => {
  const onSubmitPublicProfile = vi.fn();
  show("", "withdrawn", {
    revisionId: "50000000-0000-4000-8000-000000000001",
    onSubmitPublicProfile,
  });
  fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
  expect(onSubmitPublicProfile).toHaveBeenCalledTimes(1);
});

it("marks existing stored story or tagline as not yet submitted for review when no revision exists yet (R6)", () => {
  const onSubmitPublicProfile = vi.fn();
  show("", "", {
    bio: "Four hundred words stored before this release.",
    ministryFocus: "Community education",
    onSubmitPublicProfile,
  });
  expect(screen.getByRole("status").textContent).toContain(
    "Not yet submitted for review",
  );
  fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
  expect(onSubmitPublicProfile).toHaveBeenCalledTimes(1);
});
