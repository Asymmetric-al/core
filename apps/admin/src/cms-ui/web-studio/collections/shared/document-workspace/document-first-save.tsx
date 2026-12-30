import { Button } from "@asym/ui/components/shadcn/button";
import { useLayoutEffect, useState } from "react";

import { runDetached } from "../../../../../../lib/detached";
import {
  rememberEditorFocus,
  isOpening,
} from "../../../shell/web-studio-open-created";
import { isCreateForm } from "../../../shell/web-studio-document-create";

import type { ServerFunctionsContextType } from "@payloadcms/ui";
import type { ReactNode } from "react";

type RenderDocument = ServerFunctionsContextType["renderDocument"];

export function useFirstSave(
  collection: string,
  id: string | number | null | undefined,
  savedId: string | null,
  root: HTMLElement | null,
) {
  const supported = collection === "pages" || collection === "navigation";

  useLayoutEffect(() => {
    if (!supported || !root || id === undefined || id === null || id === "") {
      return () => undefined;
    }

    if (isOpening(id)) {
      rememberEditorFocus(null);
      root
        .querySelector<HTMLInputElement>(
          'input[name="title"], input[name="label"]',
        )
        ?.focus();
    }

    const holdFocus = () => {
      if (root.contains(document.activeElement)) {
        rememberEditorFocus(id);
      }
    };

    window.addEventListener("pagehide", holdFocus);

    return () => window.removeEventListener("pagehide", holdFocus);
  }, [id, root, supported]);

  return supported && isCreateForm(id) && savedId !== null;
}

function OpenSavedDraft({ load }: { load: () => ReturnType<RenderDocument> }) {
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
    const result = await render(request);

    if (
      Boolean(result?.Document) ||
      request.signal?.aborted ||
      !request.drawerSlug ||
      !isOpening(request.docID)
    ) {
      return result;
    }

    return {
      ...result,
      Document: <OpenSavedDraft load={() => render(request)} />,
    };
  };
