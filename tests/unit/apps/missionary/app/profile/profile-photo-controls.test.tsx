// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, expect, test, vi } from "vitest";
import { initialProfile } from "../../../../../../apps/missionary/app/profile/profile-model";
import { ProfileFormColumn } from "../../../../../../apps/missionary/app/profile/profile-form-column";

import { ImageUpload } from "../../../../../../packages/ui/components/primitives/image-upload";
import { uploadUpdateImage } from "@asym/ui/ministry-image-upload";

const uploads = {
  submitters: new Array<
    React.ComponentProps<typeof ImageUpload>["uploadFile"]
  >(),
};

function PhotoUploader(props: React.ComponentProps<typeof ImageUpload>) {
  uploads.submitters.push(props.uploadFile);

  return <ImageUpload {...props} />;
}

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
      photoUploader={avatarUrl ? PhotoUploader : undefined}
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
      updateProfile={vi.fn<() => void>()}
      onSave={vi.fn()}
      onSubmitPublicProfile={extra.onSubmitPublicProfile}
      onWithdraw={extra.onWithdraw}
      isWithdrawing={extra.isWithdrawing}
    />,
  );
}

test("offers one clear way to change the profile picture", () => {
  show("/api/media/11111111-1111-4111-8111-111111111111");
  expect(uploads.submitters).toEqual([expect.any(Function)]);
  expect(uploads.submitters).toEqual([uploadUpdateImage]);
  expect(
    screen.getByRole("textbox", { name: "Public display name" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Change photo" })).toBeTruthy();
});

test("labels the first photo once and explains the square crop before upload", () => {
  show("");
  expect(screen.getAllByText(/^Profile (?:photo|picture)$/i)).toHaveLength(1);
  expect(screen.getByText(/crop it to a square/i)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Upload photo" })).toBeTruthy();
});

test.each([
  ["submitted", "Waiting for review"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["withdrawn", "Withdrawn"],
] as const)("shows the latest %s revision state", (state, label) => {
  show("", state);
  expect(screen.getByRole("status").textContent).toContain(label);
});

test.each(["submitted", "approved"] as const)(
  "offers a withdraw control for a %s revision and calls onWithdraw",
  (state) => {
    const onWithdraw = vi.fn<() => void>();
    show("", state, {
      revisionId: "50000000-0000-4000-8000-000000000001",
      onWithdraw,
    });
    const button = screen.getByRole("button", { name: "Withdraw revision" });
    fireEvent.click(button);
    expect(onWithdraw).toHaveBeenCalledOnce();
  },
);

test.each(["rejected", "withdrawn", ""] as const)(
  "omits the withdraw control for a %s revision",
  (state) => {
    show("", state, {
      revisionId: "50000000-0000-4000-8000-000000000001",
      onWithdraw: vi.fn<() => void>(),
    });
    expect(
      screen.queryByRole("button", { name: "Withdraw revision" }),
    ).toBeNull();
  },
);

test("offers an explicit Submit for review control when withdrawn or rejected", () => {
  const onSubmitPublicProfile = vi.fn<() => void>();
  show("", "withdrawn", {
    revisionId: "50000000-0000-4000-8000-000000000001",
    onSubmitPublicProfile,
  });
  fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
  expect(onSubmitPublicProfile).toHaveBeenCalledOnce();
});

test("marks existing stored story or tagline as not yet submitted for review when no revision exists yet (R6)", () => {
  const onSubmitPublicProfile = vi.fn<() => void>();
  show("", "", {
    bio: "Four hundred words stored before this release.",
    ministryFocus: "Community education",
    onSubmitPublicProfile,
  });
  expect(screen.getByRole("status").textContent).toContain(
    "Not yet submitted for review",
  );
  fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
  expect(onSubmitPublicProfile).toHaveBeenCalledOnce();
});
