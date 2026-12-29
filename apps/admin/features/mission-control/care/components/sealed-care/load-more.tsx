import { Button } from "@asym/ui/components/shadcn/button";

interface PagedRead {
  data: object | undefined;
  isError: boolean;
  isRefetchError: boolean;
  hasNextPage: boolean;
  isFetching: boolean;
  fetchNextPage: () => Promise<object>;
  refetch: () => Promise<object>;
}

export function LoadMore({
  query,
  failure,
  more,
}: {
  query: PagedRead;
  failure: string;
  more: string;
}) {
  const again = query.data === undefined || query.isRefetchError;
  const label = query.isError ? "Try again" : more;

  return (
    <>
      {query.isError ? (
        <p role="alert" className="text-sm">
          {failure} Try again.
        </p>
      ) : null}
      {query.isError || query.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={query.isFetching}
          focusableWhenDisabled
          onClick={() => {
            (again ? query.refetch() : query.fetchNextPage()).catch(
              globalThis.reportError,
            );
          }}
        >
          {query.isFetching ? "Loading…" : label}
        </Button>
      ) : null}
    </>
  );
}
