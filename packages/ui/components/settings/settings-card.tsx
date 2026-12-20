// Adapted from ReUI Pro settings-7/settings-card.tsx (base-maia).
// Commercial source permission and provenance: docs/guides/development/reui-source-license.md.
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";

import type { ReactNode } from "react";

import { isEmptyNode } from "../../lib/react-node";

export interface SettingsCardProps {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}

export function SettingsCard({
  title,
  description,
  children,
  footer,
}: SettingsCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        {isEmptyNode(description) ? null : (
          <CardDescription>{description}</CardDescription>
        )}
      </CardHeader>
      <CardContent>{children}</CardContent>
      {isEmptyNode(footer) ? null : (
        <CardFooter>
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {footer}
          </div>
        </CardFooter>
      )}
    </Card>
  );
}
