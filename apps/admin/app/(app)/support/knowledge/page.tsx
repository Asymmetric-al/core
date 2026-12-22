import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from "@asym/ui/components/shadcn/empty";

export default function SupportKnowledgePage() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Knowledge library isn’t available yet</EmptyTitle>
        <EmptyDescription>
          Use a saved canned response for reusable reply text.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <ButtonLink
          variant="outline"
          render={
            <Link href="/support/settings/canned-responses">
              Manage canned responses
            </Link>
          }
        />
      </EmptyContent>
    </Empty>
  );
}

export const metadata = { title: "Support knowledge" };
