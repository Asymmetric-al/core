import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import type { SealedCareIntakes } from "@asym/database/sealed-care";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";

import { sealedIntakeHref } from "./sealed-care-words";

type Listed = Pick<
  SealedCareIntakes["items"][number],
  "id" | "subject" | "last_arrived_at" | "new_reply"
> &
  Partial<
    Pick<
      SealedCareIntakes["items"][number],
      "sender_name" | "sender_email" | "closed_at"
    >
  >;

export function IntakeItem({ intake }: { intake: Listed }) {
  const { formatDateTime } = useLocaleFormat();

  const sender = intake.sender_name ?? intake.sender_email ?? "No name given";

  return (
    <li>
      <Item
        variant="outline"
        size="sm"
        render={<Link href={sealedIntakeHref(intake.id)} prefetch={false} />}
      >
        <ItemContent className="min-w-0">
          <ItemTitle>
            <span className="wrap-anywhere">
              {intake.subject || "No subject"}
            </span>
          </ItemTitle>
          <ItemDescription>
            <span className="wrap-anywhere">
              {sender ? `${sender} · ` : null}
              {formatDateTime(intake.last_arrived_at, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </span>
          </ItemDescription>
        </ItemContent>
        {intake.new_reply || intake.closed_at ? (
          <ItemActions>
            {intake.new_reply ? <Badge>New reply</Badge> : null}
            {intake.closed_at ? <Badge variant="outline">Closed</Badge> : null}
          </ItemActions>
        ) : null}
      </Item>
    </li>
  );
}
