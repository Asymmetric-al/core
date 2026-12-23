export type PageCopy = {
  method: string;
  url: string;
  status: number;
  text: string;
  done: boolean;
  error?: string;
};

export type ReceivedBody = { url: string; status: number } & (
  | { text: string }
  | { unread: string }
  | { leftWithItsDocument: true }
);

export function bodyFromPageCopy(
  response: { url: string; status: number },
  copy: PageCopy | undefined,
): ReceivedBody {
  if (!copy) {
    return { ...response, unread: "no copy of it in the page" };
  }

  if (copy.error !== undefined) {
    return { ...response, unread: `the page's read failed: ${copy.error}` };
  }

  if (!copy.done) {
    return { ...response, unread: "the page had not received it whole" };
  }

  return { ...response, text: copy.text };
}

export function trackOpenDocument<Call>() {
  const callerOf = new Map<Call, number>();
  let callingDocument = 0;
  let openDocument = 0;

  return {
    called: (call: Call) => {
      callerOf.set(call, callingDocument);
    },
    leaving: () => {
      openDocument += 1;
    },
    opened: () => {
      openDocument += 1;
      callingDocument = openDocument;
    },
    isFromOpenDocument: (call: Call) => callerOf.get(call) === openDocument,
  };
}
