import type { IdentityAccess } from "@asym/api/admin/worker-clearance/contract";
import { useRef, useState } from "react";
import { z } from "zod";

import { readAccess } from "./identity-access-api";
import { isUnknownOutcome } from "../route-answer";

export function useIdentityAccess(partyId: string | null) {
  const [current, setCurrent] = useState<IdentityAccess | null>(null);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const busy = useRef(false);

  async function read() {
    try {
      setCurrent(await readAccess(partyId));
    } catch {
      setCurrent(null);
      setFailure("Couldn’t confirm access. Check again before making changes.");
    }
  }

  async function run(send?: () => Promise<void>, message = "") {
    if (busy.current) {
      return;
    }

    busy.current = true;
    setPending(true);
    setFailure("");
    setNotice("");

    try {
      if (send) {
        await send();
        setNotice(message);
      }

      await read();
    } catch (error) {
      if (isUnknownOutcome(error)) {
        setNotice(
          "Couldn’t confirm the change. Check the current access before trying again.",
        );
        await read();
      } else if (error instanceof z.ZodError) {
        setFailure(error.issues[0]?.message ?? "Check your entries.");
      } else {
        setFailure(
          error instanceof Error ? error.message : "Couldn’t change access.",
        );
      }
    } finally {
      setPending(false);
      busy.current = false;
    }
  }

  function hide() {
    setCurrent(null);
    setNotice("");
    setFailure("");
  }

  return { current, failure, hide, notice, pending, run };
}
