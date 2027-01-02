import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { Badge } from "@asym/ui/components/shadcn/badge";

import { NOT_CONFIRMED } from "../unconfirmed-write-alert";
import { LEVEL_LABELS, isUnreviewed } from "./workers-api";
import type { Worker } from "./workers-api";

export const REASON_GUIDANCE =
  "Say why, not who or where. Do not write a name, a place or contact details: reasons are kept in the audit log, which platform administrators can read.";

export const DO_NOT_PUBLISH_NOTE =
  "Withdraws their public profile, hides their updates from everyone except the author and reviewers, and stops new online gifts to them. Monthly gifts that already run go on.";

export function loginLabel(worker: Pick<Worker, "hasLogin">) {
  return worker.hasLogin ? "Linked" : "Not linked";
}

const LEVEL_VARIANTS = {
  standard: "secondary",
  sensitive: "info",
  restricted: "warning",
  high_risk: "destructive-subtle",
} as const;

export function RereadFailed({
  title,
  onRetry,
}: {
  title: string;
  onRetry: () => void;
}) {
  return (
    <DataGridRefreshNotice
      className="px-0"
      error={{
        title,
        message:
          "Anything shown is from the last successful load and may be out of date.",
        onRetry,
      }}
    />
  );
}

export function WorkerBadges({
  worker,
  unconfirmed = false,
}: {
  worker: Pick<
    Worker,
    "securityLevel" | "securityLevelSource" | "doNotPublish"
  >;
  unconfirmed?: boolean;
}) {
  if (unconfirmed) {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline">{NOT_CONFIRMED}</Badge>
      </span>
    );
  }

  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge variant={LEVEL_VARIANTS[worker.securityLevel]}>
        {LEVEL_LABELS[worker.securityLevel]}
      </Badge>
      {worker.doNotPublish ? (
        <Badge variant="outline">Do not publish</Badge>
      ) : null}
      {isUnreviewed(worker) ? (
        <Badge variant="warning">Security level unreviewed</Badge>
      ) : null}
    </span>
  );
}

export const NOT_RECALLED =
  "Emails already sent, receipts already issued and exports already completed cannot be recalled.";

const DOES_NOT_CHANGE = [
  "A Web Studio giving page made from a template keeps the title and address it was made with.",
  "A fund named after the worker keeps its name. A restriction does not rename a fund; staff rename it.",
  "Notes staff typed on gift allocations stay as written.",
  NOT_RECALLED,
  "A donor record entered without a link to this worker, and tasks or notes colleagues wrote before, can still name them. The donor app's data interface still returns their mission field and funding figures.",
  "A page already open elsewhere keeps what it shows until it reloads.",
  "A request already under way finishes with what it read.",
];

export function RestrictionEffects() {
  return (
    <div className="flex flex-col gap-2 text-sm text-muted-foreground">
      <p>
        <strong className="font-medium text-foreground">
          What a restriction changes.
        </strong>{" "}
        From the moment you confirm, this worker is shown only by their public
        alias, or not named, in the donor portal (gifts, history, receipts and
        statements), the Ministry Updates feed, comments (with no photo),
        updated receipts made from now on and receipt PDFs downloaded again, and
        colleagues&apos; Partners, Home, tasks, follow requests and giving
        figures when this person gives to or follows a colleague. Their ministry
        updates leave every feed but their own and a reviewer’s, and the public
        site, at once, and return when the restriction is lifted, except that an
        update published without review then waits for review unless staff have
        confirmed the level as Standard. Live pages that name this worker or
        link to them are taken down too, and stay down after a lift until staff
        publish each one again. Their public profile is withdrawn. Their story
        and photo need fresh approval after a lift.
      </p>
      <p>
        <strong className="font-medium text-foreground">
          What it does not change.
        </strong>
      </p>
      <ol className="flex list-decimal flex-col gap-1 pl-5">
        {DOES_NOT_CHANGE.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ol>
    </div>
  );
}
