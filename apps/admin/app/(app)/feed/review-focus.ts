import { focusIsLost, focusOn, pageHeading } from "@asym/ui/hooks";

export function reviewFocus({
  region,
  dialogOpen,
}: {
  region: () => HTMLElement | null;
  dialogOpen: () => boolean;
}) {
  let acted: {
    id: string | undefined;
    index: number;
    page: string | undefined;
  } | null = null;

  const cards = () => [
    ...(region()?.querySelectorAll<HTMLElement>("[data-review-card]") ?? []),
  ];

  const land = () => {
    const shown = region();

    if (!acted || !shown || dialogOpen()) {
      return;
    }

    const { id, index, page } = acted;
    acted = null;

    if (!focusIsLost()) {
      return;
    }

    const left = cards();
    const adjacent = left[Math.min(index, left.length - 1)];

    const card =
      left.find((item) => item.dataset.reviewCard === id) ??
      (adjacent?.dataset.reviewPage === page ? adjacent : undefined);

    focusOn(
      card?.querySelector<HTMLElement>("[role='heading']") ??
        pageHeading(shown),
    );
  };

  return {
    acting: (from: HTMLElement | null) => {
      const card = from?.closest<HTMLElement>("[data-review-card]");

      acted = card
        ? {
            id: card.dataset.reviewCard,
            index: cards().indexOf(card),
            page: card.dataset.reviewPage,
          }
        : null;
    },
    settled: () => {
      setTimeout(land, 0);
    },
  };
}
