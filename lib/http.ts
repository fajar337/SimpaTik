import { InputError } from "./remote";

export async function readBody(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  try {
    if (!reader) throw new Error();
    let length = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 8192) {
        await reader.cancel();
        throw new InputError("Permintaan terlalu besar.", 413);
      }
      chunks.push(value);
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("Permintaan tidak dapat dibaca.");
  } finally {
    reader?.releaseLock();
  }
}

export function errorResponse(error: unknown, fallback: string) {
  if (error instanceof InputError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
    return Response.json({ error: "Pemrosesan terlalu lama atau dibatalkan. Coba lagi." }, { status: 504 });
  }
  console.error(error);
  return Response.json({ error: fallback }, { status: 502 });
}
