import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { renderLive, renderMotionPhoto } from "../lib/live-photo";
import { createSession, discard, downloadStem, encode, probe, publish, renderAudio, renderSlideshow, renderVideoSd, serve } from "../lib/media";
import { mediaUrl, normalizePost } from "../lib/remote";

test("tautan TikTok dibatasi ke halaman postingan dan CDN yang diizinkan", async () => {
  const signal = AbortSignal.timeout(5000);
  assert.equal(await normalizePost(" https://m.tiktok.com/@tamu/photo/1234567890123456789?lang=id ", signal),
    "https://www.tiktok.com/@tamu/photo/1234567890123456789");
  for (const url of ["https://tiktok.com.example.org/@a/video/1234567890", "https://www.tiktok.com/@a",
    "https://www.tiktok.com@127.0.0.1/@a/video/1234567890", "https://www.tiktok.com//video/1234567890",
    "https://www.tiktok.com:444/@a/video/1234567890"]) {
    await assert.rejects(normalizePost(url, signal), /Tautan salah/);
  }
  assert.equal(mediaUrl("https://tiktokcdn-us.com.invalid.test/x"), undefined);
  assert.equal(mediaUrl("https://www.tikwm.com/api/"), undefined);
  assert.equal(mediaUrl("https://v16m.tiktokcdn-us.com/x")?.hostname, "v16m.tiktokcdn-us.com");
});

test("judul unduhan tetap aman untuk nama file Windows dan mendukung Unicode", () => {
  assert.equal(downloadStem(' "Café" / Uji\r\n🎵 ? '), "Café Uji 🎵");
  assert.equal(downloadStem("CON.mp4"), "_CON.mp4");
  assert.equal(downloadStem("..."), "Postingan TikTok");
  assert.equal(downloadStem("🎵".repeat(100)), "🎵".repeat(37));
  assert.equal(downloadStem('"doomsday bareng yuk" MISAL #marvel #avengersdoomsday'), "doomsday bareng yuk MISAL");
  assert.equal(downloadStem("#café#musik 🎵 ＃写真"), "🎵");
  assert.equal(downloadStem("C#12 #belajar"), "C#12");
  assert.equal(downloadStem("#TikTok"), "Postingan TikTok");
});

test("FFmpeg membuat audio, slideshow, dan pasangan Live Photo dengan waktu foto", async t => {
  const session = await createSession("Café 🎵");
  t.after(() => discard(session));
  const signal = AbortSignal.timeout(90_000);
  const path = join(session.dir, "sumber.mp4");
  await encode([
    "-f", "lavfi", "-i", "color=blue:size=960x720:rate=30:duration=2",
    "-f", "lavfi", "-i", "sine=frequency=550:duration=2",
    "-c:v", "libx264", "-threads", "2", "-c:a", "aac", "-shortest", path,
  ], signal);
  session.video = { path, name: "sumber.mp4", mime: "video/mp4" };
  session.embeddedAudio = true;
  const sd = await renderVideoSd(session.video, session.dir, signal);
  const { streams: [sdVideo] } = await probe(sd.path, signal);
  assert.deepEqual([sdVideo.width, sdVideo.height], [640, 480]);
  const audio = await renderAudio(session, session.dir, signal);
  assert.equal(audio.name, "Café 🎵 - Audio.m4a");
  assert.deepEqual((await probe(audio.path, signal)).streams.map(s => s.codec_name), ["aac"]);

  const photos = [];
  for (const [index, color] of ["red", "green"].entries()) {
    const name = `foto-0${index + 1}.jpg`;
    const image = join(session.dir, name);
    await encode(["-f", "lavfi", "-i", `color=${color}:size=320x240`, "-frames:v", "1", "-threads", "2", image], signal);
    photos.push({ name, path: image, mime: "image/jpeg" });
  }
  const slideshow = await renderSlideshow(session, photos, session.dir, signal);
  const info = await probe(slideshow.path, signal);
  assert.deepEqual(info.streams.map(s => s.codec_name), ["h264", "aac"]);
  assert.ok(Math.abs(Number(info.format.duration) - 2) < 0.13);

  const out = await renderLive(slideshow, session.dir, 0.2, 1.4, 0.4, session.downloadStem, signal);
  assert.equal(out.name, "Café 🎵 - Live Photo.zip");
  const jpg = await readFile(join(session.dir, "live-photo.jpg"));
  const mov = await readFile(join(session.dir, "live-photo.mov"));
  const id = /[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}/.exec(jpg.toString("latin1"))?.[0];
  assert.ok(id && mov.includes(id));
  assert.ok(jpg.includes("Apple iOS\0"));
  assert.ok(mov.includes("com.apple.quicktime.content.identifier"));
  assert.ok(mov.includes("com.apple.quicktime.still-image-time"));
  const tagged = await probe(join(session.dir, "live-photo.mov"), signal);
  assert.equal(tagged.format.tags?.["com.apple.quicktime.content.identifier"], id);
  const timedTrack = tagged.streams.find(stream => stream.codec_tag_string === "mebx");
  assert.ok(timedTrack);
  assert.ok(Math.abs(Number(timedTrack.start_time) - 0.4) < 0.04);
  const packed = await readFile(out.path);
  assert.equal(packed.readUInt32LE(0), 0x04034b50);
  assert.ok(packed.includes("Café 🎵 - Live Photo.jpg") && packed.includes("Café 🎵 - Live Photo.mov"));
  const { url, download } = publish(session, slideshow);
  const response = await serve(session.token, url.split("/").at(-1)!, new Request("http://localhost" + download, {
    headers: { range: "bytes=0-31" },
  }));
  assert.equal(response.status, 206);
  const attachment = response.headers.get("content-disposition");
  assert.match(attachment ?? "", /^attachment; filename="Cafe __ - Foto dan Lagu\.mp4";/);
  assert.equal(decodeURIComponent(attachment!.split("filename*=UTF-8''")[1]), "Café 🎵 - Foto dan Lagu.mp4");
  assert.equal(response.headers.get("content-range"), `bytes 0-31/${(await stat(slideshow.path)).size}`);
  assert.equal((await response.arrayBuffer()).byteLength, 32);

  const motionDir = join(session.dir, "motion");
  await mkdir(motionDir);
  const motion = await renderMotionPhoto(slideshow, motionDir, 0.2, 1.4, 0.4, session.downloadStem, signal);
  assert.equal(motion.name, "MVIMG_Café 🎵.MP.jpg");
  assert.equal(motion.mime, "image/jpeg");
  const combined = await readFile(motion.path);
  const metadata = combined.toString("latin1");
  assert.match(metadata, /GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1" GCamera:MotionPhotoPresentationTimestampUs="400000"/);
  assert.match(metadata, /GCamera:MicroVideoVersion="1" GCamera:MicroVideo="1" GCamera:MicroVideoOffset="\d+"/);
  assert.equal(combined.toString("ascii", 6, 12), "Exif\0\0");
  const motionVideo = /Item:Mime="video\/mp4" Item:Semantic="MotionPhoto" Item:Length="(\d+)"/.exec(metadata);
  assert.ok(motionVideo);
  assert.equal(Number(/GCamera:MicroVideoOffset="(\d+)"/.exec(metadata)?.[1]), Number(motionVideo[1]));
  const videoStart = combined.length - Number(motionVideo[1]);
  assert.equal(combined.readUInt16BE(videoStart - 2), 0xffd9);
  assert.equal(combined.toString("ascii", videoStart + 4, videoStart + 8), "ftyp");
  const extracted = join(motionDir, "extracted.mp4");
  await writeFile(extracted, combined.subarray(videoStart));
  const extractedInfo = await probe(extracted, signal);
  assert.deepEqual(extractedInfo.streams.map(stream => stream.codec_name), ["h264", "aac"]);
  assert.ok(Math.abs(Number(extractedInfo.format.duration) - 1.4) < 0.08);
});
