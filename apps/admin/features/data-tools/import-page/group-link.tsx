import { ButtonLink } from "@asym/ui/components/shadcn/button";
import type { ComponentProps, MouseEvent } from "react";

import type { RowGroup } from "./import-api";
import { groupAddress } from "./review-address";

const opensElsewhere = ({
  button,
  metaKey,
  ctrlKey,
  shiftKey,
  altKey,
}: MouseEvent) => button !== 0 || metaKey || ctrlKey || shiftKey || altKey;

export function GroupLink({
  group,
  onOpen,
  ...props
}: Pick<
  ComponentProps<typeof ButtonLink>,
  "aria-current" | "children" | "className" | "size" | "variant"
> & {
  group: RowGroup;
  onOpen: (group: RowGroup) => void;
}) {
  return (
    <ButtonLink
      {...props}
      href={groupAddress(group)}
      onClick={(event) => {
        if (!opensElsewhere(event)) {
          event.preventDefault();
          onOpen(group);
        }
      }}
    />
  );
}
