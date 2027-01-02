"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";

import { runDetached } from "../../../../../lib/detached";
import { usePagesFolders } from "./pages-folder-context";

export function FoldersNotice({ className }: { className?: string }) {
  const { library } = usePagesFolders();
  const { failure } = library;

  if (!failure || library.siteIsGone) {
    return null;
  }

  return (
    <Alert variant="destructive" role="alert" className={className}>
      <AlertDescription>
        <div className="flex flex-wrap items-center gap-2">
          <span>{failure.error}</span>
          {failure.permissionLost ? null : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => runDetached(library.refresh())}
            >
              Retry
            </Button>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}
