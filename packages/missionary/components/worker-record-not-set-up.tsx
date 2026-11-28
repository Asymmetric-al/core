import { WORKER_RECORD_NOT_SET_UP_MESSAGE } from "@asym/database/worker-record-state";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";

export function WorkerRecordNotSetUp() {
  return (
    <Card data-testid="worker-record-not-set-up">
      <CardContent className="flex flex-col items-start gap-3">
        <p role="status" className="text-sm font-medium text-foreground">
          {WORKER_RECORD_NOT_SET_UP_MESSAGE}
        </p>
      </CardContent>
    </Card>
  );
}
