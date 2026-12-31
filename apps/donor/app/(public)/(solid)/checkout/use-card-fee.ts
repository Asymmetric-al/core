import { useState } from "react";

import type { OfferedFee } from "./checkout-card-fee";

export function useCardFee(
  given: OfferedFee | null,
  saidByLink: boolean | null,
) {
  const [changed, setChanged] = useState<{ offered: OfferedFee | null }>();
  const [chosen, setChosen] = useState(saidByLink);

  const offered = changed ? changed.offered : given;

  return {
    chosen,
    choose: setChosen,
    offered,
    renew: (next: OfferedFee | null) => {
      if (offered) {
        setChosen((said) => said ?? offered.startsTicked);
      } else if (next) {
        setChosen(false);
      }

      setChanged({ offered: next });
    },
    coverFees: offered !== null && (chosen ?? offered.startsTicked),
    change: (next: OfferedFee | null) => {
      setChanged({ offered: next });

      if (next) {
        setChosen(true);
      }
    },
  };
}
