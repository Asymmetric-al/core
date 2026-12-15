// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useBoardDnd } from "../../../../../../../apps/admin/features/support-hub/components/board/use-board-dnd";
import type { BoardDragData } from "../../../../../../../apps/admin/features/support-hub/components/board/use-board-dnd";

import type { SupportConversationStatus } from "../../../../../../../apps/admin/features/support-hub/types";

const MIME_TYPE = "application/x-support-conversation";

type DropHandler = (
  data: BoardDragData,
  toStatus: SupportConversationStatus,
) => void;

function ResolvedLane({ onDrop }: { onDrop: DropHandler }) {
  const dnd = useBoardDnd({ onDrop });

  return (
    <div data-testid="resolved-lane" {...dnd.getColumnDropProps("resolved")} />
  );
}

function dropPayload(payload: string) {
  return {
    dataTransfer: {
      getData: (type: string) => (type === MIME_TYPE ? payload : ""),
      dropEffect: "none",
    },
  };
}

afterEach(() => {
  cleanup();
});

describe("useBoardDnd", () => {
  it("moves a card dropped from another lane", () => {
    const onDrop = vi.fn<DropHandler>();
    render(<ResolvedLane onDrop={onDrop} />);

    fireEvent.drop(
      screen.getByTestId("resolved-lane"),
      dropPayload(
        JSON.stringify({ conversationId: "conv-1", fromStatus: "open" }),
      ),
    );

    expect(onDrop).toHaveBeenCalledWith(
      { conversationId: "conv-1", fromStatus: "open" },
      "resolved",
    );
  });

  it("ignores a drop that names no card or comes from the same lane", () => {
    const onDrop = vi.fn<DropHandler>();
    render(<ResolvedLane onDrop={onDrop} />);
    const lane = screen.getByTestId("resolved-lane");

    fireEvent.drop(
      lane,
      dropPayload(JSON.stringify({ conversationId: 7, fromStatus: "open" })),
    );
    fireEvent.drop(lane, dropPayload("not json"));
    fireEvent.drop(
      lane,
      dropPayload(
        JSON.stringify({ conversationId: "conv-1", fromStatus: "resolved" }),
      ),
    );

    expect(onDrop).not.toHaveBeenCalled();
  });
});
