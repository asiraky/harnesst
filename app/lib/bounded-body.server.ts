export type BoundedBody = { over: true } | { over: false; text: string };

/** Read a request body, giving up as soon as it passes `maxBytes`. */
export async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<BoundedBody> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { over: true };
  }
  if (!request.body) return { over: false, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { over: true };
    }
    chunks.push(value);
  }
  return { over: false, text: Buffer.concat(chunks).toString("utf8") };
}
