import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { withAppBasePath } from "@asym/database/document-reload";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { runDetached } from "../../../../../../lib/detached";
import {
  rememberEditorFocus,
  isOpening,
} from "../../../shell/web-studio-open-created";
import { runWithin } from "../../../shell/web-studio-save-request";
import {
  documentCreates,
  isCreateForm,
} from "../../../shell/web-studio-document-create";

import type { ServerFunctionsContextType } from "@payloadcms/ui";
import type { ReactNode, RefObject } from "react";

type RenderDocument = ServerFunctionsContextType["renderDocument"];

export function useFirstSave(
  collection: string,
  id: string | number | null | undefined,
  savedId: string | null,
  root: HTMLElement | null,
) {
  useLayoutEffect(() => {
    if (root && isOpening(id)) {
      rememberEditorFocus(null);
      root
        .querySelector<HTMLInputElement>(
          'input[name="title"], input[name="label"]',
        )
        ?.focus();
    }
  }, [id, root]);

  return useSyncExternalStore(
    documentCreates.subscribe,
    () =>
      isCreateForm(id)
        ? (savedId ?? documentCreates.completedId(`/${collection}`))
        : null,
    () => null,
  );
}

export function SavedDraftLink({
  path,
  submittedFrom,
}: {
  path: string | null;
  submittedFrom?: RefObject<Element | null>;
}) {
  const link = useRef<HTMLAnchorElement>(null);

  useLayoutEffect(() => {
    if (!path) {
      return () => undefined;
    }

    const timer = window.setTimeout(() => {
      const holder = document.activeElement;

      if (
        !holder ||
        holder === document.body ||
        holder.closest("[inert], :disabled") ||
        (holder === submittedFrom?.current && holder.matches("[readonly]"))
      ) {
        link.current?.focus();
      }
    }, budgetLimit("save.requestTime"));

    return () => window.clearTimeout(timer);
  }, [path, submittedFrom]);

  return (
    <div
      className={path ? "flex flex-wrap items-center gap-3 text-sm" : "sr-only"}
    >
      <span role="status">{path ? "Saved. Opening your draft." : null}</span>
      {path ? (
        <a
          ref={link}
          className={buttonVariants({ variant: "outline" })}
          href={withAppBasePath(path)}
        >
          Open saved draft
        </a>
      ) : null}
    </div>
  );
}

function OpenSavedDraft({
  load,
}: {
  load: () => Promise<Awaited<ReturnType<RenderDocument>> | null>;
}) {
  const [editor, setEditor] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);

  async function open() {
    setBusy(true);
    const result = await load();
    setEditor(result?.Document);
    setBusy(false);
  }

  return (
    editor ?? (
      <div className="grid gap-4 p-6">
        <p role="alert">
          Your work was saved. We couldn’t open it. Check your connection and
          try again.
        </p>
        <Button
          type="button"
          ref={(button) => {
            button?.focus();
          }}
          disabled={busy}
          onClick={() => runDetached(open())}
        >
          Open saved draft
        </Button>
      </div>
    )
  );
}

export const retrySavedDrawer =
  (render: RenderDocument): RenderDocument =>
  async (request) => {
    if (!request.drawerSlug || !isOpening(request.docID)) {
      return await render(request);
    }

    const load = () =>
      runWithin(request.signal, budgetLimit("save.requestTime"), (signal) =>
        render({ ...request, signal }),
      );

    const result = await load();

    if (result && Boolean(result.Document)) {
      return result;
    }

    return {
      data: {},
      preferences: { fields: {} },
      Document: request.signal?.aborted ? null : <OpenSavedDraft load={load} />,
    };
  };
