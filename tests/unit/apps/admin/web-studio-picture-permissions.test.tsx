// @vitest-environment jsdom

import { PictureRow } from "../../../../apps/admin/src/cms-ui/web-studio/media/PictureRow";
import { pictureUse } from "@asym/api/cms/media/picture-use";
import type {
  PictureUse,
  PictureAnswer,
} from "@asym/api/cms/media/picture-use";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const ASSET = "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f";

afterEach(cleanup);

describe("picture permissions in the library and the picker", () => {
  const unanswered: PictureUse = {
    assetId: ASSET,
    siteId: "00000000-0000-4000-8000-000000000006",
    website: "Harbor",
    revision: 0,
    source: null,
    lastDay: null,
    safety: null,
    state: "needs_review",
    reason: "unanswered",
  };

  const save = vi.fn<(answer: PictureAnswer) => Promise<PictureUse>>();

  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  const choose = vi.fn<() => void>();

  it("requires the safety answer and a deliberate confirmation, then returns focus to the questions", async () => {
    save.mockResolvedValue({
      ...unanswered,
      revision: 1,
      source: "own",
      safety: "no",
      state: "allowed",
      reason: "confirmed",
    });
    render(
      <PictureRow
        use={unanswered}
        canPublish
        save={save}
        website="your website"
        choose={choose}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Use this picture" }),
    ).toBeNull();
    click("Answer the questions");
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "We made it" }));
    expect(
      screen
        .getByRole("button", { name: "Save answers" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I confirm that this picture may be shown to everyone on your website.",
      }),
    );
    click("Save answers");
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        assetId: ASSET,
        siteId: unanswered.siteId,
        action: "confirm",
        revision: 0,
        source: "own",
        lastDay: null,
        safety: "no",
      }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Answer the questions" }),
      ),
    );
    expect(choose).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        document.querySelector('[data-ui-sdk-announcer][aria-live="polite"]')
          ?.textContent,
      ).toBe("Answers saved. Allowed."),
    );
  });

  it.each(["own", "licensed", "given", "unsure"] as const)(
    "offers confirmation only for a known %s source and a No",
    (source) => {
      for (const safety of ["no", "yes", "unsure"] as const) {
        const row = render(
          <PictureRow
            use={{ ...unanswered, source, safety }}
            website="Harbor"
            canPublish
            save={save}
          />,
        );

        click("Answer the questions");
        expect(Boolean(screen.queryByRole("checkbox"))).toBe(
          source !== "unsure" && safety === "no",
        );
        row.unmount();
      }
    },
  );

  it("keeps the revision the publisher read and never confirms a change to the safety answer", async () => {
    const record = vi
      .fn<(answer: PictureAnswer) => Promise<PictureUse>>()
      .mockRejectedValue(
        new Error("The answers changed. Cancel and review them."),
      );

    const { rerender } = render(
      <PictureRow use={unanswered} website="Harbor" canPublish save={record} />,
    );

    click("Answer the questions");
    fireEvent.click(
      screen.getByRole("radio", { name: "We were given permission to use it" }),
    );
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    expect(screen.queryByRole("checkbox")).toBeNull();

    rerender(
      <PictureRow
        use={{
          ...unanswered,
          revision: 1,
          state: "blocked",
          reason: "withdrawn",
        }}
        website="Harbor"
        canPublish
        save={record}
      />,
    );
    const submit = screen.getByRole("button", { name: "Save answers" });
    submit.focus();
    click("Save answers");
    const refusal = await screen.findByText(/The answers changed/);
    await waitFor(() => expect(document.activeElement).toBe(refusal));
    expect(record).toHaveBeenCalledWith({
      siteId: unanswered.siteId,
      assetId: ASSET,
      action: "save",
      revision: 0,
      source: "given",
      safety: "yes",
      lastDay: null,
    });
  });

  it("requires a reason to withdraw an old picture and sends no free text", async () => {
    const record = vi
      .fn<(answer: PictureAnswer) => Promise<PictureUse>>()
      .mockResolvedValue({
        ...unanswered,
        revision: 1,
        state: "blocked",
        reason: "withdrawn",
      });

    render(
      <PictureRow use={unanswered} website="Harbor" canPublish save={record} />,
    );
    click("Withdraw permission");
    expect(
      screen
        .getByRole("button", { name: "Withdraw permission" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("radio", { name: "Somebody needs protection" }),
    );
    expect(screen.getByText(/hides this picture on Harbor/)).toBeTruthy();
    expect(
      screen.getByText(
        /description and caption stay on every page that uses it. If they name somebody, change them and publish the page again, or withdraw the page./,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/Other websites may still show this picture/),
    ).toBeTruthy();
    expect(screen.getByText(/Contain image/)).toBeTruthy();
    click("Withdraw permission");
    await waitFor(() =>
      expect(record).toHaveBeenCalledWith({
        siteId: unanswered.siteId,
        assetId: ASSET,
        action: "withdraw",
        revision: 0,
        reason: "safety",
      }),
    );
  });

  it("warns before an unconfirmed change can hide a live picture and removes the warning on confirmation", () => {
    render(
      <PictureRow
        use={{
          ...unanswered,
          revision: 1,
          state: "allowed",
          reason: "confirmed",
          source: "own",
          safety: "no",
        }}
        website="your website"
        canPublish
        save={save}
      />,
    );
    expect(
      screen.getByText(
        "This picture may be shown. Publish each page where you add it. If a page stopped showing it, publish that page again.",
      ),
    ).toBeTruthy();
    click("Answer the questions");
    const warning = /hides this picture on Harbor/;
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.click(
      screen.getByRole("radio", { name: "We have a licence for the web" }),
    );
    expect(screen.getByText(warning)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    expect(screen.getByText(warning)).toBeTruthy();
    expect(
      screen.getByText(/confirm it and publish each affected page again/),
    ).toBeTruthy();
    expect(screen.queryByText(/with a publisher/)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("explains a safety withdrawal to staff even when the questions are closed", () => {
    render(
      <PictureRow
        use={pictureUse.parse({
          ...unanswered,
          revision: 2,
          reason: "withdrawn",
          state: "blocked",
          safetyWithdrawal: true,
        })}
        website="Harbor"
        canPublish={false}
        save={save}
      />,
    );
    expect(screen.getByText(/somebody needs protection/)).toBeTruthy();
    expect(
      screen.getByText(/Other websites may still show this picture/),
    ).toBeTruthy();
    expect(
      screen.getByText(/Ask a publisher to use Contain image/),
    ).toBeTruthy();
  });

  it("still warns a publisher about the safety withdrawal after an editor answered the questions", () => {
    render(
      <PictureRow
        use={pictureUse.parse({
          ...unanswered,
          revision: 3,
          source: "own",
          safety: "no",
          reason: "confirmation",
          safetyWithdrawal: true,
        })}
        website="Harbor"
        canPublish
        save={save}
      />,
    );

    const warning =
      /withdrawn because somebody needs protection. Make sure that has changed before you confirm./;

    expect(screen.getByText(warning)).toBeTruthy();
    click("Answer the questions");
    expect(screen.getByRole("checkbox")).toBeTruthy();
    expect(screen.getByText(warning)).toBeTruthy();
  });

  it("warns about existing uses of an unanswered picture before saving a new answer", () => {
    render(
      <PictureRow
        use={unanswered}
        website="Harbor"
        canPublish={false}
        save={save}
      />,
    );
    expect(
      screen.getByText("Answer the questions about this picture first."),
    ).toBeTruthy();
    click("Answer the questions");
    fireEvent.click(screen.getByRole("radio", { name: "We made it" }));
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    expect(screen.getByText(/hides this picture on Harbor/)).toBeTruthy();
    expect(
      screen.getByText(/Somebody who may publish has to confirm this/),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Last day of use (optional)"), {
      target: { value: "2001-01-01" },
    });
    expect(screen.queryByText(/Somebody who may publish/)).toBeNull();
    expect(screen.getByText(/last day of use has passed/i)).toBeTruthy();
  });

  it("offers the questions without confirmation for editors and only lets them choose allowed pictures", () => {
    const { rerender } = render(
      <PictureRow
        use={{ ...unanswered, reason: "consent", state: "blocked" }}
        website="Harbor"
        canPublish={false}
        save={save}
        choose={choose}
      />,
    );

    expect(screen.getByText(/can’t check consent/)).toBeTruthy();
    click("Answer the questions");
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "We made it" }));
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    expect(screen.queryByText(/Somebody who may publish/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    expect(
      screen.getByText("Somebody who may publish has to confirm this."),
    ).toBeTruthy();
    click("Cancel");
    rerender(
      <PictureRow
        use={{
          ...unanswered,
          revision: 2,
          state: "allowed",
          reason: "confirmed",
        }}
        canPublish={false}
        save={save}
        website="Harbor"
        choose={choose}
      />,
    );
    click("Use this picture");
    expect(choose).toHaveBeenCalledOnce();
  });
});
