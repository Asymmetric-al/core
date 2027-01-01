import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { useForm } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import { reloadWebStudioDocument } from "../../../../../cms/web-studio-document-load";

const path = `${WEB_STUDIO_API_PATH}/payload-locked-documents`;

const locks = z.object({
  docs: z.array(z.object({ id: z.guid(), anotherTab: z.boolean() })),
});

export function OtherEditingTab({
  collection,
  displaced,
  openedAt,
  failed,
  setReadOnly,
  id,
}: {
  collection: string;
  displaced: boolean;
  openedAt: string | null;
  failed?: boolean;
  setReadOnly: (value: boolean) => void;
  id: string;
}) {
  const { formRef, setDisabled } = useForm();
  const announce = useStatusAnnouncer();

  const [state, setState] = useState<"open" | "saving" | "failed" | "taken">(
    "open",
  );

  const query = useQuery({
    queryKey: [
      "web-studio",
      "editing-tab",
      collection,
      id,
      openedAt,
      displaced,
    ],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        depth: "0",
        "where[document.relationTo][equals]": collection,
        "where[document.value][equals]": id,
      });

      const response = await fetch(`${path}?${params}`, {
        cache: "no-store",
        signal,
      });

      return response.ok
        ? (locks
            .safeParse((await readJsonBody(response)).body)
            .data?.docs.find((row) => displaced || row.anotherTab)?.id ?? null)
        : null;
    },
  });

  const lock = state === "taken" && !displaced ? null : query.data;
  const blocked = Boolean(lock || failed || displaced);

  useEffect(() => {
    if (blocked) {
      setDisabled(true);
      setReadOnly(true);

      return () => {
        setReadOnly(false);
        setDisabled(false);
      };
    }

    return () => undefined;
  }, [blocked, setDisabled, setReadOnly]);

  useEffect(() => {
    if (state !== "taken" || blocked) {
      return () => undefined;
    }

    announce("You can edit this draft now.");

    const frame = requestAnimationFrame(() => {
      const first = formRef.current?.querySelector<HTMLElement>(
        'input[name="title"]:enabled, input[name="label"]:enabled, [contenteditable="true"]',
      );

      const heading = document.querySelector<HTMLElement>("h1");
      (first ?? heading)?.focus();
    });

    return () => cancelAnimationFrame(frame);
  }, [announce, blocked, formRef, state]);

  if (!blocked || (displaced && !lock && !failed)) {
    return null;
  }

  async function transfer() {
    setState("saving");

    try {
      const response = await fetch(`${path}/${lock}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });

      setState(response.ok ? "taken" : "failed");
    } catch {
      setState("failed");
    }
  }

  return (
    <Alert variant="warning" role={displaced ? "group" : "alert"}>
      <AlertDescription>
        {failed || state === "failed" ? (
          <>
            We couldn’t confirm the change. Reload before taking over.{" "}
            <Button type="button" onClick={() => reloadWebStudioDocument()}>
              Reload
            </Button>
          </>
        ) : (
          <>
            You’re editing in another tab. Taking over will stop saves there.{" "}
            <Button
              type="button"
              focusableWhenDisabled
              aria-busy={state === "saving"}
              disabled={state === "saving"}
              onClick={() => runDetached(transfer())}
            >
              Take over editing
            </Button>
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}
