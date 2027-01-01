"use client";

import type { CommandState } from "../../hooks/use-repeatable-command";
import { readAddressRefusal } from "../../lib/address-refusal";
import { CommandNotice } from "./CommandNotice";

const CHANGED =
  "Somebody else changed this setup. Check it again before you activate it.";

export function ActivationNotice({ command }: { command: CommandState }) {
  const isBehind = readAddressRefusal(command.error)?.name === "changed";

  return (
    <CommandNotice
      command={command}
      title="The address isn’t live"
      words={isBehind ? CHANGED : undefined}
    />
  );
}
