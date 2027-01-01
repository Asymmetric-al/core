import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";

export function NotHereYet() {
  return (
    <div className="max-w-3xl">
      <Alert variant="info" role="note">
        <AlertTitle>Not available yet</AlertTitle>
        <AlertDescription>
          <p>Setting up an email address isn’t available here yet.</p>
        </AlertDescription>
      </Alert>
    </div>
  );
}
