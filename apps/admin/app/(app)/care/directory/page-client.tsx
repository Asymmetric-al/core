"use client";

import { readLoadFailure } from "@asym/database/load-failure";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";

import { runDetached } from "../../_lib/route-guards";

import { CareDirectoryLimitNote } from "@/features/mission-control/care/components/care-directory-limit-note";
import {
  CareNoAccessState,
  isCareAccessDeniedError,
} from "@/features/mission-control/care/components/care-no-access-state";
import { CarePersonnelGrid } from "@/features/mission-control/care/components/care-personnel-grid";
import { useCarePersonnel } from "@/features/mission-control/care/hooks/use-care";

const DIRECTORY_DESCRIPTION = "See each worker’s care status and last contact.";

function CareDirectoryContent() {
  const personnel = useCarePersonnel();

  const failure = readLoadFailure(personnel.error, {
    hasRows: personnel.dataUpdatedAt > 0,
  });

  if (failure.blocking && isCareAccessDeniedError(failure.blocking)) {
    return (
      <CareNoAccessState
        title="Care directory"
        description={DIRECTORY_DESCRIPTION}
      />
    );
  }

  const canShow = failure.blocking === null;

  return (
    <PageShell
      title="Care directory"
      description={DIRECTORY_DESCRIPTION}
      density="compact"
    >
      {canShow && !personnel.isLoading ? (
        <CareDirectoryLimitNote
          shown={personnel.data.length}
          total={personnel.personnelTotal}
        />
      ) : null}
      <CarePersonnelGrid
        personnel={canShow ? personnel.data : []}
        activities={personnel.activities}
        requirements={personnel.requirements}
        lastContacts={personnel.lastContacts}
        isLoading={personnel.isLoading}
        error={
          failure.blocking
            ? {
                title: "The directory could not load",
                message: "Check your connection and try again.",
                onRetry: () => runDetached(personnel.refetch()),
              }
            : null
        }
        refreshError={
          failure.retained
            ? {
                title: "Couldn’t refresh the directory",
                message: "This is the last loaded list. It may be out of date.",
                onRetry: () => runDetached(personnel.refetch()),
              }
            : null
        }
      />
    </PageShell>
  );
}

export default function CareDirectoryPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("care.access")) {
    return (
      <CareNoAccessState
        title="Care directory"
        description={DIRECTORY_DESCRIPTION}
      />
    );
  }

  return <CareDirectoryContent />;
}
