import { errorResponse, readBody } from "../../../lib/http";
import { limited } from "../../../lib/media";
import { inspect } from "../../../lib/posts";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const { url } = await readBody(request);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]);
    return Response.json(await limited(() => inspect(url, signal)));
  } catch (error) {
    return errorResponse(error, "Gagal memeriksa tautan TikTok. Periksa koneksi dan coba lagi.");
  }
}
