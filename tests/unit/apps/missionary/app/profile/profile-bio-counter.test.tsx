// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ProfileFormColumn } from "../../../../../../apps/missionary/app/profile/profile-form-column";
import { initialProfile } from "../../../../../../apps/missionary/app/profile/profile-model";

afterEach(cleanup);

function showStory(bioWordCount: number) {
  render(
    <ProfileFormColumn
      profile={{ ...initialProfile }}
      validationErrors={{}}
      bioWordCount={bioWordCount}
      initials="JH"
      updateProfile={vi.fn<() => void>()}
      onSave={vi.fn()}
    />,
  );
}

test.each([
  [0, "0 of 600 words"],
  [150, "150 of 600 words"],
  [600, "600 of 600 words"],
  [601, "601 of 600 words"],
])(
  "counts %i optional story words against the 600-word save limit, with no word target",
  (count, label) => {
    showStory(count);
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText(/aim for/i)).toBeNull();
  },
);
