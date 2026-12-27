export function createCheckedFetch() {
  const transportFailures: unknown[] = [];

  function checkedFetch(handler: typeof fetch): typeof fetch {
    return async (input, init) => {
      try {
        return await handler(input, init);
      } catch (error) {
        transportFailures.push(error);
        throw error;
      }
    };
  }

  return { checkedFetch, transportFailures };
}
