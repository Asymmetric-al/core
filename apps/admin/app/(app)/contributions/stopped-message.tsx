import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import type { ParkedProviderMessage } from "@asym/database/types";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Badge } from "@asym/ui/components/shadcn/badge";

import { stoppedMessageWords } from "./stopped-message-words";

export function StoppedMessage({
  message,
  titleId,
}: {
  message: ParkedProviderMessage;
  titleId: string;
}) {
  const { formatDate } = useLocaleFormat();

  const words = stoppedMessageWords(message, (at) =>
    formatDate(at, { dateStyle: "long" }),
  );

  return (
    <div className="grid gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={titleId} className="text-base font-medium">
          {words.title}
        </h3>
        {message.testMode ? (
          <Badge variant="outline">Test payment</Badge>
        ) : null}
      </div>
      <p>
        The payment provider told Core on{" "}
        {formatDate(message.toldAt, { dateStyle: "long" })}.
        {words.told ? ` ${words.told}` : null}
      </p>
      <dl className="grid gap-2">
        <div>
          <dt className="text-muted-foreground">What stopped it</dt>
          <dd>{words.cause}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">What Core holds</dt>
          <dd>
            {words.held}
            {words.paid ? ` ${words.paid}` : null}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Next step</dt>
          <dd>{words.next}</dd>
        </div>
      </dl>
      {message.contributionId ? (
        <Link
          href={`/contributions/${encodeURIComponent(message.contributionId)}`}
          className="justify-self-start underline underline-offset-4"
        >
          Open the gift
        </Link>
      ) : null}
    </div>
  );
}
