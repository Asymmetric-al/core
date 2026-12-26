import type { ListAnswer } from "@asym/api/admin/imports-migration/import-list-answer";
import {
  LIST_WORDS,
  startOf,
} from "@asym/api/admin/imports-migration/import-list-words";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";

import { newImportAddress } from "../tabs";

export function NoImports({ offered }: Pick<ListAnswer, "offered">) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h3>{LIST_WORDS.empty}</h3>
        </EmptyTitle>
        <EmptyDescription>{LIST_WORDS.peopleImport}</EmptyDescription>
        <EmptyDescription>{LIST_WORDS.giftFile}</EmptyDescription>
      </EmptyHeader>
      {offered.length === 0 ? null : (
        <EmptyContent>
          {offered.map(({ kind, label }) => (
            <ButtonLink
              key={kind}
              variant="outline"
              render={<Link href={newImportAddress(kind)} />}
            >
              {startOf(label)}
            </ButtonLink>
          ))}
        </EmptyContent>
      )}
    </Empty>
  );
}

export function NoMatch({ onClear }: { onClear: () => void }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h3>{LIST_WORDS.noMatch}</h3>
        </EmptyTitle>
        <EmptyDescription>{LIST_WORDS.noMatchNextStep}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" variant="outline" onClick={onClear}>
          {LIST_WORDS.clear}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
