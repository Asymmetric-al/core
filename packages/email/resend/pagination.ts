const RESEND_MAX_PAGE_SIZE = 100;

interface ResendPageCursor {
  limit: number;
  after?: string;
}

interface ResendListPage<Data, ProviderError> {
  data: Data | null;
  error: ProviderError | null;
}

type CollectedResendPages<Row, ProviderError> =
  | { error: ProviderError; rows: Row[]; complete: false }
  | { error: null; rows: Row[]; complete: boolean };

interface CollectResendPagesOptions<
  Data extends ResendListData,
  Row,
  ProviderError,
> {
  fetchPage: (
    cursor: ResendPageCursor,
  ) => Promise<ResendListPage<Data, ProviderError>>;
  rowsOf: (data: Data) => Row[];
  idOf: (row: Row) => string | null;
  maxPages: number;
  reachedEnd?: (pageRows: Row[]) => boolean;
}

interface ResendListData {
  has_more?: boolean;
}

export async function collectResendPages<
  Data extends ResendListData,
  Row,
  ProviderError,
>(
  options: CollectResendPagesOptions<Data, Row, ProviderError>,
): Promise<CollectedResendPages<Row, ProviderError>> {
  const rows: Row[] = [];
  let after: string | undefined;

  for (let page = 0; page < options.maxPages; page++) {
    const response = await options.fetchPage(
      after
        ? { limit: RESEND_MAX_PAGE_SIZE, after }
        : { limit: RESEND_MAX_PAGE_SIZE },
    );

    if (response.error !== null) {
      return { error: response.error, rows, complete: false };
    }

    if (response.data === null) {
      return { error: null, rows, complete: false };
    }

    const pageRows = options.rowsOf(response.data);

    if (pageRows.length > RESEND_MAX_PAGE_SIZE) {
      rows.push(...pageRows.slice(0, RESEND_MAX_PAGE_SIZE));

      return { error: null, rows, complete: false };
    }

    rows.push(...pageRows);

    if (response.data.has_more !== true || options.reachedEnd?.(pageRows)) {
      return { error: null, rows, complete: true };
    }

    const lastRow = pageRows.at(-1);
    const lastId = lastRow === undefined ? null : options.idOf(lastRow);

    if (!lastId) {
      return { error: null, rows, complete: false };
    }

    after = lastId;
  }

  return { error: null, rows, complete: false };
}
