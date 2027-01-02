import { Badge } from "@asym/ui/components/shadcn/badge";
import { CircleCheck, CircleDashed } from "lucide-react";

import { openInWords } from "./donor-terms-words";

export const OpenBadge = ({ open, done }: { open: number; done: string }) => (
  <Badge variant={open > 0 ? "outline" : "success"}>
    {open > 0 ? (
      <CircleDashed aria-hidden="true" />
    ) : (
      <CircleCheck aria-hidden="true" />
    )}
    {open > 0 ? openInWords(open) : done}
  </Badge>
);
