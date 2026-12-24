// A route's response that records the status and body it was given.

export function res() {
  const out = { statusCode: 0, body: "" };
  return {
    out,
    io: {
      writeHead(status: number) {
        out.statusCode = status;
        return this;
      },
      end(chunk?: string) {
        out.body = chunk ?? "";
        return this;
      },
    },
  };
}
