import { open, rm } from "node:fs/promises";
import { createSession, discard, prepareHd, publish, readPhoto, readVideo, remoteFile, type FileItem, type Session } from "./media";
import { getProvider, InputError, mediaUrl, normalizePost } from "./remote";
import type { Post } from "./types";

async function coverFor(session: Session, value: unknown, signal: AbortSignal) {
  const url = mediaUrl(value);
  if (!url) return;
  try {
    const { path, size } = await remoteFile(session, url, 2 * 1024 * 1024, signal);
    const handle = await open(path, "r");
    const bytes = Buffer.alloc(12);
    try { await handle.read(bytes); } finally { await handle.close(); }
    const mime = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? "image/jpeg"
      : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" ? "image/webp"
      : bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png" : undefined;
    if (mime) return publish(session, { path, name: "sampul", mime }).url;
    session.size -= size;
    await rm(path, { force: true });
  } catch (error) {
    if (signal.aborted) throw error;
  }
}

export async function inspect(value: unknown, signal: AbortSignal): Promise<Post> {
  const canonical = await normalizePost(value, signal);
  const { data, code, msg } = await getProvider(canonical, signal);
  if (Number(code) !== 0 || !data) {
    if (Number(code) === 10401) throw new InputError("Kunci API TikWM di server ditolak.", 502);
    if ([10429, 10430].includes(Number(code))) throw new InputError("Batas permintaan TikWM tercapai. Coba lagi nanti.", 503);
    if (/private|privat/i.test(msg ?? "")) throw new InputError("Postingan ini privat. Gunakan tautan postingan publik.", 403);
    if (/deleted|removed/i.test(msg ?? "")) throw new InputError("Postingan ini sudah dihapus.", 404);
    if (/too many|rate|busy|timeout|limit/i.test(msg ?? "")) throw new InputError("Penyedia TikTok sedang sibuk. Coba lagi sebentar.", 503);
    throw new InputError("Postingan tidak dapat ditemukan. Cek tautannya atau pastikan postingan masih publik.", 404);
  }

  const title = data.title?.trim() || "Postingan TikTok";
  const session = await createSession(title);
  try {
    session.music = mediaUrl(data.music_info?.play) ?? mediaUrl(data.music);
    const common = { token: session.token, title, author: data.author?.unique_id || "" };

    if (Array.isArray(data.images) && data.images.length) {
      if (data.images.length > 35) throw new InputError("Postingan berisi lebih dari 35 foto.", 413);
      for (let offset = 0; offset < data.images.length; offset += 4) {
        const batch = await Promise.allSettled(data.images.slice(offset, offset + 4).map(async (value, index) => {
          const url = mediaUrl(value);
          if (!url) throw new InputError("Sumber salah satu foto tidak tersedia.", 502);
          return readPhoto(session, url, offset + index, signal);
        }));
        for (const result of batch) {
          if (result.status === "rejected") throw result.reason;
          session.photos.push(result.value);
        }
      }
      const photos = session.photos.map(({ sd, hd }, index) => {
        const preview = publish(session, sd);
        return { index, url: preview.url, sd: preview.download, hd: hd && publish(session, hd).download };
      });
      return { ...common, kind: "photo", photos, audio: Boolean(session.music) };
    }

    if (new URL(canonical).pathname.includes("/photo/")) {
      throw new InputError("Penyedia tidak mengembalikan foto untuk postingan ini.", 502);
    }
    const urls = [...new Map([data.play, data.hdplay, data.wmplay].flatMap(value => {
      const url = mediaUrl(value);
      return url ? [[url.href, url] as const] : [];
    })).values()];
    const results = await Promise.allSettled(urls.map(url => readVideo(session, url, signal)));
    signal.throwIfAborted();
    const videos = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const edge = (video: typeof videos[number]) => Math.min(video.width, video.height);
    const pixels = (video: typeof videos[number]) => video.width * video.height;
    const hd = videos.filter(video => edge(video) >= 720).sort((a, b) => pixels(b) - pixels(a))[0];
    const sd = videos.find(video => !hd || edge(video) < edge(hd));
    const best = hd ?? sd;
    if (!best) throw new InputError("Video dari postingan ini tidak dapat diunduh. Coba lagi sebentar.", 502);
    if (hd && !sd) session.hdOnly = hd.file;
    const audioVideo = best.audio ? best : videos.find(video => video.audio);
    session.video = audioVideo?.file;
    session.embeddedAudio = Boolean(audioVideo);
    let hdFile: FileItem | undefined;
    if (hd) {
      try {
        hdFile = await prepareHd(session, hd, AbortSignal.any([signal, AbortSignal.timeout(45_000)]));
      } catch (error) {
        signal.throwIfAborted();
        console.error("Gagal menyiapkan video HD.", error);
        if (!sd) throw new InputError("Gagal menyiapkan video HD. Coba cek ulang tautannya.", 502);
      }
    }
    const option = (video: typeof best, file: typeof best.file) => ({
      ...publish(session, file), width: video.width, height: video.height,
    });
    const cover = await coverFor(session, data.cover, signal);
    return { ...common, kind: "video", cover, duration: best.duration ?? (data.duration || undefined),
      sd: sd && option(sd, { ...sd.file, name: session.downloadStem + " - SD.mp4" }),
      hd: hd && hdFile && option(hd, hdFile), audio: Boolean(session.music || session.embeddedAudio) };
  } catch (error) {
    await discard(session);
    throw error;
  }
}
