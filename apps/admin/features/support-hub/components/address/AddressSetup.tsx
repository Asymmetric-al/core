"use client";

import { useState } from "react";

import { takeArrival } from "../../lib/address-arrival";
import { CanceledSetup } from "./CanceledSetup";
import { LiveAddress } from "./LiveAddress";
import { OpenSetup } from "./OpenSetup";
import type { OpenedSetup } from "./OpenSetup";
import { SetupSteps } from "./SetupSteps";

function SetupStage({ desk, details }: OpenedSetup) {
  const { setup } = details;
  const [hasArrived] = useState(() => takeArrival(setup.id));
  const [atFirst] = useState(setup.stage);

  if (setup.stage === "canceled") {
    return (
      <CanceledSetup
        arrives={atFirst !== "canceled"}
        inboxes={desk.inboxes}
        setup={setup}
      />
    );
  }

  if (setup.stage === "active") {
    return (
      <LiveAddress arrives={atFirst !== "active"} desk={desk} setup={setup} />
    );
  }

  return <SetupSteps arrives={hasArrived} desk={desk} details={details} />;
}

export function AddressSetup({ setupId }: { setupId: string }) {
  return (
    <OpenSetup noun="this setup" setupId={setupId}>
      {(opened) => <SetupStage key={setupId} {...opened} />}
    </OpenSetup>
  );
}
