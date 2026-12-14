import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { cn } from "@asym/ui/lib/utils";
import { AlertCircle, ChevronRight } from "lucide-react";
import * as React from "react";

interface Alert {
  id: number;
  type: string;
  count: number;
  label: string;
}

interface AlertsSectionProps {
  alerts: Alert[];
}

export function AlertsSection({ alerts }: AlertsSectionProps) {
  return (
    <Card className="border-zinc-100 bg-white shadow-sm rounded-xl overflow-hidden">
      <CardHeader className="p-5 pb-3 border-b border-zinc-50">
        <div className="flex items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-lg bg-rose-50 text-rose-600 border border-rose-100/50">
            <AlertCircle className="size-4.5" />
          </div>
          <CardTitle className="text-xs font-bold uppercase tracking-widest text-zinc-400">
            Tactical Alerts
          </CardTitle>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <div className="divide-y divide-zinc-50">
          {alerts.map((alert) => (
            <Link
              key={alert.id}
              href={`/donors?filter=${alert.type}`}
              className="group flex items-center justify-between p-4 transition-colors hover:bg-zinc-50/50"
            >
              <div className="flex items-center gap-3">
                <div
                  className={cn(
                    "size-1.5 rounded-full",
                    alert.type === "at-risk" && "bg-amber-500",
                    alert.type === "new" && "bg-emerald-500",
                    alert.type !== "at-risk" &&
                      alert.type !== "new" &&
                      "bg-rose-500",
                  )}
                />
                <span className="text-xs font-bold text-zinc-900 uppercase tracking-tight">
                  {alert.label}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <Badge className="bg-zinc-100 text-zinc-900 border-none font-bold text-xs h-4.5 px-1.5 rounded-md">
                  {alert.count}
                </Badge>
                <ChevronRight className="size-3.5 text-zinc-300 group-hover:text-zinc-900 transition-colors" />
              </div>
            </Link>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
