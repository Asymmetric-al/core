type Send = (...request: Parameters<typeof fetch>) => Promise<Response>;

const replies = new WeakMap<ReadableStream, Response>();

export function rememberRangeReplies(send: Send): Send {
  return async (input, init) => {
    const reply = await send(input, init);

    if (reply.body && new Headers(init?.headers).has("range")) {
      replies.set(reply.body, reply);
    }

    return reply;
  };
}

export const rangeReplyOf = (body: ReadableStream) => replies.get(body);
