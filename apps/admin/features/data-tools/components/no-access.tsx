import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";

import { RequestAccess } from "./request-access";

export function NoAccess() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h2>{DATA_TOOLS_WORDS.noAccess}</h2>
        </EmptyTitle>
        <EmptyDescription>{DATA_TOOLS_WORDS.noAccessNextStep}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <RequestAccess />
      </EmptyContent>
    </Empty>
  );
}
