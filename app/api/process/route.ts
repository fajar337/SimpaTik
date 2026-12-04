import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { errorResponse, readBody } from "../../../lib/http";
import { renderLive, renderMotionPhoto } from "../../../lib/live-photo";
import { findSession, lease, limited, publish, renderAudio, renderSlideshow, renderVideoSd, zip, type Session } from "../../../lib/media";
import { InputError } from "../../../lib/remote";

export const runtime = "nodejs";

function selectedPhotos(body: Record<string, unknown>, session: Session) {
  if (body.quality !== "sd" && body.quality !== "hd") throw new InputError("Pilih kualitas SD atau HD.");
  const indices: unknown = body.indices;
  if (!Array.isArray(indices) || !indices.length || indices.length > session.photos.length ||
      indices.some(index => !Number.isInteger(index) || index < 0 || index >= session.photos.length)) {
    throw new InputError("Pilih sedikitnya satu foto yang tersedia.");
  }
  const ordered = new Set(indices);
  return session.photos.flatMap((photo, index) => {
    if (!ordered.has(index)) return [];
    const file = photo[body.quality as "sd" | "hd"];
    if (!file) throw new InputError("HD tidak tersedia untuk salah satu foto pilihan.");
    return [file];
  });
}

async function output(body: Record<string, unknown>, session: Session, dir: string, signal: AbortSignal) {
  switch (body.action) {
    case "audio": return renderAudio(session, dir, signal);
    case "video-sd":
      if (!session.hdOnly) throw new InputError("Video SD olahan tidak tersedia.");
      return { ...await renderVideoSd(session.hdOnly, dir, signal), name: session.downloadStem + " - SD.mp4" };
    case "zip": {
      const files = selectedPhotos(body, session);
      const name = `${session.downloadStem} - Foto ${String(body.quality).toUpperCase()}.zip`;
      return { ...await zip(dir, "foto-tiktok.zip", files, signal), name };
    }
    case "slideshow": return renderSlideshow(session, selectedPhotos(body, session), dir, signal);
    case "live":
    case "motion": {
      const { start, duration, still, source } = body;
      const file = typeof source === "string" ? session.files.get(source) : undefined;
      if (!file || file.mime !== "video/mp4") throw new InputError("Pilih video untuk membuat foto bergerak.");
      if (typeof start !== "number" || !Number.isFinite(start) || start < 0 ||
          typeof duration !== "number" || !Number.isFinite(duration) || duration < 0.5 || duration > 3 ||
          typeof still !== "number" || !Number.isFinite(still) || still < 0 || still >= duration) {
        throw new InputError("Pilih cuplikan 0,5–3 detik dan frame di dalam cuplikan.");
      }
      const render = body.action === "motion" ? renderMotionPhoto : renderLive;
      return render(file, dir, start, duration, still, session.downloadStem, signal);
    }
    default: throw new InputError("Jenis unduhan tidak tersedia.");
  }
}

export async function POST(request: Request) {
  try {
    const body = await readBody(request);
    return Response.json(await limited(async () => {
      const session = findSession(body.token);
      if (session.processing) throw new InputError("Tunggu sampai unduhan sebelumnya selesai.", 409);
      if (session.files.size > session.photos.length * 2 + 24 || session.size > 512 * 1024 * 1024) {
        throw new InputError("Batas hasil sesi tercapai. Cek ulang tautannya untuk memulai sesi baru.", 413);
      }
      const release = lease(session);
      session.processing = true;
      let dir: string | undefined;
      try {
        dir = await mkdtemp(join(session.dir, "hasil-"));
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(180_000)]);
        const file = await output(body, session, dir, signal);
        const name = basename(file.path);
        for (const other of await readdir(dir)) {
          if (other !== name) await rm(join(dir, other), { force: true });
        }
        session.size += (await stat(file.path)).size;
        return publish(session, file);
      } catch (error) {
        if (dir) await rm(dir, { recursive: true, force: true });
        throw error;
      } finally {
        session.processing = false;
        release();
      }
    }));
  } catch (error) {
    return errorResponse(error, "Gagal menyiapkan unduhan. Coba lagi atau cek ulang tautannya.");
  }
}
