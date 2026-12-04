import { errorResponse } from "../../../../../lib/http";
import { serve } from "../../../../../lib/media";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ token: string; key: string }> }) {
  try {
    const { token, key } = await params;
    return await serve(token, key, request);
  } catch (error) {
    return errorResponse(error, "Gagal mengunduh file. Cek ulang tautannya.");
  }
}
