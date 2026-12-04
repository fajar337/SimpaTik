import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadStem, probe } from "../lib/media";
import type { Output, Post } from "../lib/types";

const base = process.argv[2] ?? "http://localhost:3000";
const videoLink = process.argv[3] ?? "https://www.tiktok.com/@scout2015/video/6718335390845095173";
const photoLink = "https://www.tiktok.com/@natgeo/photo/7466527368044088619";
const shortLink = "https://vt.tiktok.com/ZS4Ng6129/";

async function json(path: string, payload: object, status = 200) {
  const result = await fetch(base + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    signal: AbortSignal.timeout(185_000),
  });
  const data = await result.json();
  assert.equal(result.status, status, JSON.stringify(data));
  return data;
}

async function download(url: string, filename: string) {
  const result = await fetch(base + url, { signal: AbortSignal.timeout(30_000) });
  assert.equal(result.status, 200);
  const name = result.headers.get("content-disposition")?.split("filename*=UTF-8''")[1];
  assert.equal(name && decodeURIComponent(name), filename);
  const data = Buffer.from(await result.arrayBuffer());
  assert.ok(data.length > 0);
  return data;
}

function zipNames(data: Buffer) {
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0);
  let offset = data.readUInt32LE(end + 16);
  const files: string[] = [];
  while (offset < end) {
    assert.equal(data.readUInt32LE(offset), 0x02014b50);
    const nameLength = data.readUInt16LE(offset + 28);
    files.push(data.toString("utf8", offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
  }
  return files;
}

async function main() {
  const dir = await mkdtemp(join(tmpdir(), "simpantik-test-"));
  async function inspectFile(url: string, name: string) {
    const data = await download(url, name);
    const file = join(dir, name);
    await writeFile(file, data);
    return probe(file, AbortSignal.timeout(20_000));
  }
  async function process(post: Post, action: string, params: object = {}): Promise<Output> {
    return json("/api/process", { action, token: post.token, ...params });
  }
  async function live(post: Post, source: string) {
    const out = await process(post, "live", { start: 0.25, duration: 2, still: 0.6, source: source.split("/").at(-1) });
    const title = downloadStem(post.title) + " - Live Photo";
    const zip = await download(out.download, title + ".zip");
    assert.deepEqual(zipNames(zip), [title + ".jpg", title + ".mov", "CARA-IMPOR.txt"]);
  }
  async function motion(post: Post, source: string) {
    const out = await process(post, "motion", { start: 0.25, duration: 2, still: 0.6, source: source.split("/").at(-1) });
    const image = await download(out.download, `MVIMG_${downloadStem(post.title)}.MP.jpg`);
    assert.equal(image.readUInt16BE(0), 0xffd8);
    assert.ok(image.includes('Camera:MotionPhotoPresentationTimestampUs="600000"'));
    const item = /Item:Semantic="MotionPhoto" Item:Length="(\d+)"/.exec(image.toString("latin1"));
    assert.ok(item);
    assert.equal(image.toString("ascii", image.length - Number(item[1]) + 4, image.length - Number(item[1]) + 8), "ftyp");
  }

  try {
    const invalid = await json("/api/post", { url: "https://example.org/" }, 400);
    assert.match(invalid.error, /Tautan salah/);
    const missing = await json("/api/post", { url: "https://www.tiktok.com/@_/video/1000000000000000000" }, 404);
    assert.match(missing.error, /tidak dapat ditemukan/);
    console.log("Tautan salah dan postingan yang tidak ditemukan: lulus");

    const video: Post = await json("/api/post", { url: videoLink });
    assert.equal(video.kind, "video");
    assert.ok(video.cover && video.duration && video.sd && video.hd && video.audio);
    const videoName = downloadStem(video.title);
    for (const [quality, option] of [["sd", video.sd], ["hd", video.hd]] as const) {
      const { streams } = await inspectFile(option.download, `${videoName} - ${quality.toUpperCase()}.mp4`);
      const track = streams.find(stream => stream.codec_type === "video");
      assert.deepEqual([track?.width, track?.height], [option.width, option.height]);
      if (quality === "hd") assert.equal(track?.codec_name, "h264");
    }
    const audio = await process(video, "audio");
    assert.equal((await inspectFile(audio.download, videoName + " - Audio.m4a")).streams[0].codec_name, "aac");
    await live(video, video.hd.url);
    await motion(video, video.hd.url);
    console.log(`Video publik: lulus, ${video.sd.width}×${video.sd.height} dan ${video.hd.width}×${video.hd.height}, M4A, ZIP Live Photo dan MVIMG`);

    const photo: Post = await json("/api/post", { url: photoLink });
    assert.equal(photo.kind, "photo");
    assert.equal(photo.photos.length, 4);
    assert.ok(photo.photos[0].hd && photo.audio);
    const photoName = downloadStem(photo.title);
    const sd = await inspectFile(photo.photos[0].sd, photoName + " - foto-01 - SD.jpg");
    const hd = await inspectFile(photo.photos[0].hd, photoName + " - foto-01 - HD.jpg");
    assert.equal(sd.streams[0].codec_name, "mjpeg");
    assert.equal(hd.streams[0].codec_name, "mjpeg");
    assert.ok(hd.streams[0].width! > sd.streams[0].width!);
    const photoAudio = await process(photo, "audio");
    const photoAudioInfo = await inspectFile(photoAudio.download, photoName + " - Audio.m4a");
    assert.equal(photoAudioInfo.streams[0].codec_name, "aac");
    for (const indices of [[3, 1], [0, 1, 2, 3]]) {
      const out = await process(photo, "zip", { quality: "sd", indices });
      const expected = indices.toSorted((a, b) => a - b).map(index => `${photoName} - foto-0${index + 1} - SD.jpg`);
      assert.deepEqual(zipNames(await download(out.download, photoName + " - Foto SD.zip")), expected);
    }
    for (const indices of [[1], [3, 1]]) {
      const out = await process(photo, "slideshow", { quality: "hd", indices });
      const info = await inspectFile(out.download, photoName + " - Foto dan Lagu.mp4");
      assert.deepEqual(info.streams.map(stream => stream.codec_name), ["h264", "aac"]);
      assert.ok(Math.abs(Number(info.format.duration) - Number(photoAudioInfo.format.duration)) < 0.15);
      if (indices.length > 1) {
        await live(photo, out.url);
        await motion(photo, out.url);
      }
    }
    console.log("Carousel empat foto: lulus, SD/HD, M4A, ZIP pilihan/semua, MP4 satu/beberapa foto, ZIP Live Photo dan MVIMG");

    const short: Post = await json("/api/post", { url: shortLink });
    assert.ok(short.kind === "photo" && short.photos.length > 0);
    console.log("Tautan pendek vt.tiktok.com: lulus");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
