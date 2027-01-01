import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";

export function AdministratorsOnly() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>This is for administrators</EmptyTitle>
        <EmptyDescription>
          Only an administrator of your organization can set up an email
          address. Please ask one of them.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
