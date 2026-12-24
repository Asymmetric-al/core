"use client";

import {
  TenantLink as Link,
  useTenantRouter,
} from "@asym/auth/tenant-navigation";
import { startSealedCaseSchema } from "@asym/database/sealed-care";
import type { SealedCareCases } from "@asym/database/sealed-care";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useState } from "react";

import {
  isSealedCareRefused,
  useSealedCareCases,
  useStartSealedCase,
} from "../../hooks/use-care";
import { CareTextDialog } from "./care-text-dialog";
import {
  CARE_ROLE_LABELS,
  problemIn,
  sealedCaseHref,
} from "./sealed-care-words";
import { useEmergencyClock } from "./use-emergency-clock";

export const SEALED_CASES_EXPLANATION =
  "Only the people named on a sealed case can read it, or know that it exists. A case you are not on shows here only while you use emergency access.";

function StartCaseDialog({
  personnelId,
  onClose,
}: {
  personnelId: string;
  onClose: () => void;
}) {
  const start = useStartSealedCase(personnelId);
  const router = useTenantRouter();

  return (
    <CareTextDialog
      title="Start a sealed case"
      label="What is this case for?"
      hint="A few words, such as “Support after a loss”. Only people on the case see it."
      oneLine
      problemWith={(purpose) =>
        problemIn(startSealedCaseSchema.pick({ purpose: true }), { purpose })
      }
      failure="The case may not have started. Your text is kept; try again with the same words, and it starts only once."
      submit="Start case"
      submitting="Starting…"
      onSubmit={async (purpose) => {
        const { id } = await start.mutateAsync({ purpose });
        router.push(sealedCaseHref(id));
      }}
      onClose={onClose}
    >
      You become its lead and are the only person on it. On the next page you
      can add others who have Member Care access.
    </CareTextDialog>
  );
}

function CaseList({ cases }: { cases: SealedCareCases["cases"] }) {
  const { formatDateTime } = useLocaleFormat();

  return (
    <ul className="flex flex-col gap-2">
      {cases.map((sealed) => (
        <li key={sealed.id}>
          <Item
            variant="outline"
            size="sm"
            render={<Link href={sealedCaseHref(sealed.id)} prefetch={false} />}
          >
            <ItemContent className="min-w-0">
              <ItemTitle>
                <span className="wrap-anywhere">{sealed.purpose}</span>
              </ItemTitle>
              <ItemDescription>
                Started{" "}
                {formatDateTime(sealed.created_at, { dateStyle: "medium" })}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {sealed.closed_at ? (
                <Badge variant="outline">Closed</Badge>
              ) : null}
              <Badge
                variant={
                  sealed.standing === "emergency" ? "warning" : "secondary"
                }
              >
                {sealed.standing === "emergency"
                  ? "Emergency access"
                  : CARE_ROLE_LABELS[sealed.standing]}
              </Badge>
            </ItemActions>
          </Item>
        </li>
      ))}
    </ul>
  );
}

export function SealedCasesSection({ personnelId }: { personnelId: string }) {
  const query = useSealedCareCases(personnelId);
  const [starting, setStarting] = useState(false);
  const clock = useEmergencyClock(query.data?.emergency?.expires_at ?? null);

  if (query.isPending) {
    return (
      <div aria-busy="true">
        <Skeleton className="h-24 rounded-lg" />
      </div>
    );
  }

  if (!query.data || isSealedCareRefused(query.error)) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn’t load sealed cases</AlertTitle>
        <AlertDescription>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              query.refetch().catch(globalThis.reportError);
            }}
          >
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const cases = query.data.cases.filter(
    (sealed) => !(clock.over && sealed.standing === "emergency"),
  );

  return (
    <div className="flex flex-col items-start gap-4">
      {cases.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          You are not on a sealed case for this person.
        </p>
      ) : (
        <div className="w-full">
          <CaseList cases={cases} />
        </div>
      )}
      <Button size="sm" onClick={() => setStarting(true)}>
        Start a sealed case
      </Button>
      {starting ? (
        <StartCaseDialog
          personnelId={personnelId}
          onClose={() => setStarting(false)}
        />
      ) : null}
    </div>
  );
}
