import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { path as ffmpeg } from "@seankit/ffmpeg";
import { path as ffprobe } from "@seankit/ffprobe";
import { ZipFile } from "yazl";
import { InputError, getMedia } from "./remote";
import type { Output } from "./types";

const exec = promisify(execFile);
const ttl = 20 * 60_000;
const mediaLimit = 180 * 1024 * 1024;
const formats = "mov,mp3,aac,wav,ogg,jpeg_pipe,png_pipe,webp_pipe,gif,bmp_pipe,tiff_pipe,image2";
const fileUrl = (token: string, key: string) => `/api/file/${token}/${key}`;

export type FileItem = { path: string; name: string; mime: string };
export type Session = {
  token: string;
  dir: string;
  downloadStem: string;
  files: Map<string, FileItem>;
  photos: Array<{ sd: FileItem; hd?: FileItem }>;
  video?: FileItem;
  hdOnly?: FileItem;
  embeddedAudio?: boolean;
  music?: URL;
  size: number;
  timer?: ReturnType<typeof setTimeout>;
  active: number;
  processing: boolean;
};

const runtime = globalThis as typeof globalThis & {
  simpanTik?: { sessions: Map<string, Session>; busy: number };
};
const state = runtime.simpanTik ??= { sessions: new Map(), busy: 0 };

function renew(session: Session) {
  clearTimeout(session.timer);
  session.timer = setTimeout(() => {
    if (session.active) renew(session);
    else void discard(session).catch(console.error);
  }, ttl);
  session.timer.unref();
}

export async function discard(session: Session) {
  clearTimeout(session.timer);
  state.sessions.delete(session.token);
  await rm(session.dir, { recursive: true, force: true, maxRetries: 3 });
}

export function downloadStem(title: string) {
  const cleaned = title.toWellFormed().normalize("NFC")
    .replace(/(?<![\p{L}\p{M}\p{N}_])(?:[#＃][\p{L}\p{M}\p{N}_]+)+/gu, " ")
    .replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "");
  let stem = "";
  for (const character of cleaned) {
    if (Buffer.byteLength(stem + character) > 150) break;
    stem += character;
  }
  stem = stem.replace(/[. ]+$/, "") || "Postingan TikTok";
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem) ? "_" + stem : stem;
}

export async function createSession(title: string): Promise<Session> {
  if (state.sessions.size >= 12) throw new InputError("Penyimpanan sementara penuh. Coba lagi beberapa menit.", 503);
  const session: Session = {
    token: randomUUID(), dir: await mkdtemp(join(tmpdir(), "simpantik-")), downloadStem: downloadStem(title),
    files: new Map(), photos: [], size: 0, active: 0, processing: false,
  };
  state.sessions.set(session.token, session);
  renew(session);
  return session;
}

export function findSession(token: unknown) {
  const session = typeof token === "string" ? state.sessions.get(token) : undefined;
  if (!session) throw new InputError("Sesi unduhan kedaluwarsa. Cek ulang tautannya.", 404);
  return session;
}

export function lease(session: Session) {
  session.active++;
  renew(session);
  return () => {
    session.active--;
    renew(session);
  };
}

export async function limited<T>(run: () => Promise<T>) {
  if (state.busy >= 3) throw new InputError("Server sedang memproses unduhan lain. Coba lagi sebentar.", 503);
  state.busy++;
  try { return await run(); }
  finally { state.busy--; }
}

export function publish(session: Session, file: FileItem): Output {
  const key = randomUUID();
  session.files.set(key, file);
  const url = fileUrl(session.token, key);
  return { url, download: url + "?unduh=1" };
}

export async function remoteFile(session: Session, url: URL, limit: number, signal: AbortSignal) {
  const path = join(session.dir, randomUUID());
  const response = await getMedia(url, signal);
  let received = 0;
  try {
    await pipeline(response, new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        session.size += chunk.length;
        if (received > limit || session.size > mediaLimit * 2) {
          callback(new InputError("Ukuran media melebihi batas pemrosesan server.", 413));
        } else callback(null, chunk);
      },
    }), createWriteStream(path), { signal });
    return { path, size: received };
  } catch (error) {
    session.size -= received;
    await rm(path, { force: true });
    throw error;
  }
}

type Stream = {
  codec_type: string; codec_name: string; width?: number; height?: number;
  pix_fmt?: string;
  codec_tag_string?: string; start_time?: string;
  disposition?: { attached_pic?: number };
};

export async function probe(path: string, signal: AbortSignal) {
  const binary = process.env.FFPROBE_PATH || ffprobe || "ffprobe";
  const { stdout } = await exec(binary, [
    "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", formats, "-show_streams", "-show_format", "-of", "json", path,
  ], { signal, timeout: 15_000, windowsHide: true });
  return JSON.parse(stdout) as {
    streams: Stream[];
    format: { duration?: string; format_name: string; tags?: Record<string, string> };
  };
}

export async function encode(args: string[], signal: AbortSignal, cwd?: string) {
  const binary = process.env.FFMPEG_PATH || ffmpeg || "ffmpeg";
  await exec(binary, [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-filter_threads", "1", ...args,
  ], { signal, cwd, timeout: 120_000, windowsHide: true });
}

export const input = (path: string) => ["-protocol_whitelist", "file", "-format_whitelist", formats, "-threads", "2", "-i", path];
const scaleToSd = "scale='if(gte(iw,ih),-2,480)':'if(gte(iw,ih),480,-2)'";

const photoFormats: Record<string, string> = {
  mjpeg: "jpg", png: "png", webp: "webp", gif: "gif", bmp: "bmp", tiff: "tiff",
};

export async function readPhoto(session: Session, url: URL, index: number, signal: AbortSignal) {
  const { path } = await remoteFile(session, url, 12 * 1024 * 1024, signal);
  const data = await probe(path, signal);
  const { codec_name, width = 0, height = 0 } = data.streams[0] ?? {};
  const ext = photoFormats[codec_name];
  if (!ext || !width || !height || width * height > 40_000_000) {
    throw new InputError("Format salah satu foto tidak dapat dibaca.", 502);
  }
  const name = `${session.downloadStem} - foto-${String(index + 1).padStart(2, "0")}`;
  const original = { path, name: `${name} - SD.${ext}`, mime: "image/" + (ext === "jpg" ? "jpeg" : ext) };
  const shortEdge = Math.min(width, height);
  if (shortEdge < 720) return { sd: original };

  const resized = join(session.dir, randomUUID() + ".jpg");
  await encode([...input(path), "-frames:v", "1", "-vf", scaleToSd, "-q:v", "3", resized], signal);
  return { sd: { path: resized, name: name + " - SD.jpg", mime: "image/jpeg" },
    hd: { ...original, name: `${name} - HD.${ext}` } };
}

export async function readVideo(session: Session, url: URL, signal: AbortSignal) {
  const { path, size } = await remoteFile(session, url, mediaLimit, signal);
  try {
    const { streams, format } = await probe(path, signal);
    const video = streams.find(stream => stream.codec_type === "video" && !stream.disposition?.attached_pic);
    if (!video?.width || !video.height || !format.format_name.split(",").includes("mp4") || video.width * video.height > 40_000_000) {
      throw new InputError("Format video dari TikTok tidak dapat dibaca.", 502);
    }
    const audio = streams.find(stream => stream.codec_type === "audio");
    return {
      file: { path, name: "video-tiktok.mp4", mime: "video/mp4" },
      width: video.width, height: video.height,
      audio: Boolean(audio),
      videoCodec: video.codec_name,
      pixelFormat: video.pix_fmt,
      audioCodec: audio?.codec_name,
      duration: Number(format.duration) || undefined,
    };
  } catch (error) {
    session.size -= size;
    await rm(path, { force: true });
    throw error;
  }
}

export async function prepareHd(
  session: Session, source: Awaited<ReturnType<typeof readVideo>>, signal: AbortSignal,
): Promise<FileItem> {
  const name = session.downloadStem + " - HD.mp4";
  const compatibleVideo = source.videoCodec === "h264" && ["yuv420p", "yuvj420p"].includes(source.pixelFormat ?? "");
  const compatibleAudio = !source.audioCodec || source.audioCodec === "aac";
  if (compatibleVideo && compatibleAudio) return { ...source.file, name };

  const path = join(session.dir, randomUUID() + ".mp4");
  try {
    await encode([
      ...input(source.file.path), "-map", "0:V:0", "-map", "0:a:0?",
      ...(compatibleVideo ? ["-c:v", "copy"] : ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "veryfast", "-threads", "2"]),
      "-c:a", compatibleAudio ? "copy" : "aac", "-movflags", "+faststart", path,
    ], signal);
    session.size += (await stat(path)).size;
    return { path, name, mime: "video/mp4" };
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
}

export async function renderAudio(session: Session, dir: string, signal: AbortSignal): Promise<FileItem> {
  const target = join(dir, "audio-tiktok.m4a");
  async function extract(source: string) {
    await encode([...input(source), "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "192k", target], signal);
    return { path: target, name: session.downloadStem + " - Audio.m4a", mime: "audio/mp4" };
  }
  if (session.music) {
    try {
      const original = await remoteFile(session, session.music, 40 * 1024 * 1024, signal);
      try { return await extract(original.path); }
      finally {
        session.size -= original.size;
        await rm(original.path, { force: true });
      }
    } catch (error) {
      if (signal.aborted) throw error;
      if (!session.embeddedAudio) throw new InputError("Audio asli tidak dapat diunduh. Coba cek ulang tautannya.", 502);
    }
  }
  if (session.video && session.embeddedAudio) return extract(session.video.path);
  throw new InputError("Audio tidak tersedia untuk postingan ini.", 404);
}

export async function renderVideoSd(source: FileItem, dir: string, signal: AbortSignal): Promise<FileItem> {
  const name = "video-tiktok-sd.mp4";
  const path = join(dir, name);
  await encode([
    ...input(source.path), "-map", "0:v:0", "-map", "0:a:0?", "-vf", scaleToSd,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-threads", "2",
    "-c:a", "aac", "-movflags", "+faststart", path,
  ], signal);
  return { path, name, mime: "video/mp4" };
}

export async function zip(dir: string, name: string, files: FileItem[], signal: AbortSignal, note?: string) {
  const archive = new ZipFile();
  for (const file of files) archive.addFile(file.path, file.name, { compress: false });
  if (note) archive.addBuffer(Buffer.from(note), "CARA-IMPOR.txt");
  const path = join(dir, name);
  const writing = pipeline(archive.outputStream, createWriteStream(path), { signal });
  archive.end();
  await writing;
  return { path, name, mime: "application/zip" };
}

export async function renderSlideshow(session: Session, files: FileItem[], dir: string, signal: AbortSignal): Promise<FileItem> {
  const audio = await renderAudio(session, dir, signal);
  const duration = Number((await probe(audio.path, signal)).format.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 300) throw new InputError("Durasi audio tidak didukung untuk membuat slideshow.", 422);
  const path = join(dir, "foto-dengan-lagu.mp4");
  const fps = 30;
  const totalFrames = Math.max(files.length, Math.ceil(duration * fps));
  const segments: string[] = [];
  const fit = "scale=720:1280:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1";
  for (const [index, file] of files.entries()) {
    const frames = Math.round((index + 1) * totalFrames / files.length) - Math.round(index * totalFrames / files.length);
    const segment = `slide-${index}.mp4`;
    segments.push(segment);
    await encode([
      ...input(file.path), "-an", "-vf", fit + `,loop=loop=-1:size=1:start=0,setpts=N/(${fps}*TB)`,
      "-r", String(fps), "-frames:v", String(frames), "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-preset", "veryfast", "-threads", "2", join(dir, segment),
    ], signal);
  }
  const list = join(dir, "slides.txt");
  await writeFile(list, segments.map(segment => `file '${segment}'`).join("\n"));
  await encode([
    "-protocol_whitelist", "file", "-f", "concat", "-safe", "1", "-i", basename(list), ...input(audio.path),
    "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-t", String(duration), "-movflags", "+faststart", path,
  ], signal, dir);
  return { path, name: session.downloadStem + " - Foto dan Lagu.mp4", mime: "video/mp4" };
}

export async function serve(token: string, key: string, request: Request) {
  const session = findSession(token);
  const file = session.files.get(key);
  if (!file) throw new InputError("File unduhan tidak ditemukan.", 404);
  const release = lease(session);
  try {
    const { size } = await stat(file.path);
    const headers = new Headers({
      "Content-Type": file.mime, "Cache-Control": "private, no-store", "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
    });
    if (new URL(request.url).searchParams.has("unduh")) {
      const ascii = file.name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\x20-\x7e]|[<>:"/\\|?*]/g, "_");
      const encoded = encodeURIComponent(file.name).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase());
      headers.set("Content-Disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`);
    }
    const range = request.headers.get("range");
    let start = 0;
    let end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match?.[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      } else if (match?.[2] && Number(match[2]) > 0) {
        start = Math.max(0, size - Number(match[2]));
      } else start = size;
      if (start >= size || end < start) {
        release();
        headers.set("Content-Range", `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    headers.set("Content-Length", String(end - start + 1));
    const stream = createReadStream(file.path, { start, end });
    stream.once("close", release);
    return new Response(Readable.toWeb(stream) as ReadableStream, { status: range ? 206 : 200, headers });
  } catch (error) {
    release();
    throw error;
  }
}
