import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encode, input, probe, zip, type FileItem } from "./media";
import { InputError } from "./remote";
import { liveImport } from "./types";

const word = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(value); return b; };
const uint = (value: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(value >>> 0); return b; };
const ascii = (value: string) => Buffer.from(value, "ascii");
const bytes = (...parts: Buffer[]) => Buffer.concat(parts);
const zeros = Buffer.alloc;

function box(type: string | number, ...body: Buffer[]) {
  const payload = bytes(...body);
  return bytes(uint(payload.length + 8), typeof type === "string" ? ascii(type) : uint(type), payload);
}
const full = (type: string, flags: number, ...body: Buffer[]) => box(type, uint(flags), ...body);

function atoms(data: Buffer) {
  const entries: Array<{ type: string; offset: number; raw: Buffer; body: Buffer }> = [];
  for (let offset = 0; offset + 8 <= data.length;) {
    const size = data.readUInt32BE(offset);
    if (size < 8 || offset + size > data.length) throw new Error("Struktur MOV tidak didukung.");
    entries.push({ type: data.toString("ascii", offset + 4, offset + 8), offset,
      raw: data.subarray(offset, offset + size), body: data.subarray(offset + 8, offset + size) });
    offset += size;
  }
  return entries;
}

export function tagJpeg(jpeg: Buffer, identifier: string) {
  if (jpeg.readUInt16BE(0) !== 0xffd8) throw new Error("Foto utama bukan JPEG.");
  const id = ascii(identifier + "\0");
  const ifd = (tag: number, type: number, size: number, offset: number) =>
    bytes(word(1), word(tag), word(type), uint(size), uint(offset), uint(0));
  const maker = bytes(ascii("Apple iOS\0"), word(1), ascii("MM"), ifd(17, 2, id.length, 32), id);
  const exif = bytes(ascii("Exif\0\0MM"), word(42), uint(8),
    ifd(0x8769, 4, 1, 26), ifd(0x927c, 7, maker.length, 44), maker);
  return bytes(jpeg.subarray(0, 2), word(0xffe1), word(exif.length + 2), exif, jpeg.subarray(2));
}

export function tagMovie(movie: Buffer, identifier: string, stillSeconds: number) {
  const top = atoms(movie);
  const moov = top.at(-1);
  if (moov?.type !== "moov") throw new Error("Header MOV harus berada di akhir file.");
  const children = atoms(moov.body);
  const mvhd = children.find(atom => atom.type === "mvhd");
  if (!mvhd || mvhd.body[0] !== 0) throw new Error("Header waktu MOV tidak didukung.");
  const scale = mvhd.body.readUInt32BE(12);
  const still = Math.round(scale * stillSeconds);
  const trackId = mvhd.body.readUInt32BE(mvhd.body.length - 4);
  const tracks = children.filter(atom => atom.type === "trak");
  const videoTrack = tracks.map(atom => atoms(atom.body)).find(track => {
    const media = track.find(atom => atom.type === "mdia");
    return media && atoms(media.body).some(atom => atom.type === "hdlr" && atom.body.toString("ascii", 8, 12) === "vide");
  });
  const tkhd = videoTrack?.find(atom => atom.type === "tkhd");
  if (!tkhd || tkhd.body[0] !== 0) throw new Error("Trek video MOV tidak didukung.");
  const videoId = tkhd.body.readUInt32BE(12);
  const newHeader = Buffer.from(mvhd.raw);
  newHeader.writeUInt32BE(trackId + 1, newHeader.length - 4);

  const sample = box(1, Buffer.from([255]));
  const key = box(1, box("keyd", ascii("mdta"), ascii("com.apple.quicktime.still-image-time")),
    box("dtyp", uint(0), uint(65)));
  const sampleEntry = box("mebx", zeros(6), word(1), box("keys", key));
  const tables = box("stbl",
    full("stsd", 0, uint(1), sampleEntry),
    full("stts", 0, uint(1), uint(1), uint(1)),
    full("stsc", 0, uint(1), uint(1), uint(1), uint(1)),
    full("stsz", 0, uint(0), uint(1), uint(sample.length)),
    full("stco", 0, uint(1), uint(moov.offset + 8)));
  const handler = (role: string, subtype: string, label: string) =>
    full("hdlr", 0, ascii(role + subtype + "appl"), zeros(8), Buffer.from([label.length]), ascii(label));
  const media = box("mdia",
    full("mdhd", 0, zeros(8), uint(scale), uint(1), word(0x55c4), word(0)),
    handler("mhlr", "meta", "Core Media Metadata"),
    box("minf",
      box("gmhd", full("gmin", 0, word(0x40), word(0x8000), word(0x8000), word(0x8000), zeros(4))),
      handler("dhlr", "alis", "Core Media Data Handler"),
      box("dinf", full("dref", 0, uint(1), full("alis", 1))),
      tables));
  const identity = bytes(...[0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(uint));
  const edit = (duration: number, start: number) => bytes(uint(duration), uint(start), word(1), word(0));
  const edits = still ? [edit(still, -1), edit(1, 0)] : [edit(1, 0)];
  const timedTrack = box("trak",
    full("tkhd", 15, zeros(8), uint(trackId), uint(0), uint(still + 1), zeros(16), identity, zeros(8)),
    box("edts", full("elst", 0, uint(edits.length), ...edits)),
    box("tref", box("cdsc", uint(videoId))), media);
  const metadata = box("meta",
    full("hdlr", 0, uint(0), ascii("mdta"), zeros(12), Buffer.from([0])),
    full("keys", 0, uint(1), box("mdta", ascii("com.apple.quicktime.content.identifier"))),
    box("ilst", box(1, box("data", uint(1), uint(0), ascii(identifier)))));

  // Header lama berada setelah media, sehingga posisi semua sampel video dan audio tetap sama.
  return bytes(movie.subarray(0, moov.offset), box("mdat", sample),
    box("moov", ...children.filter(atom => atom.type !== "meta").map(atom => atom === mvhd ? newHeader : atom.raw), timedTrack, metadata));
}

async function renderStillClip(source: FileItem, dir: string, start: number, duration: number, still: number, format: "mov" | "mp4", signal: AbortSignal) {
  const sourceDuration = Number((await probe(source.path, signal)).format.duration);
  if (!Number.isFinite(sourceDuration) || start + duration > sourceDuration + 0.04) {
    throw new InputError("Cuplikan melewati akhir video. Geser awal atau pendekkan cuplikan.", 422);
  }
  const jpg = join(dir, "live-photo.jpg");
  const clip = join(dir, "clip." + format);
  const stillFrame = Math.min(Math.max(0, Math.floor(duration * 30) - 1), Math.round(still * 30));
  await encode([
    "-ss", String(start), ...input(source.path), "-t", String(duration),
    "-map", "0:v:0", "-map", "0:a:0?", "-vf",
    "fps=30,scale='min(1080,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "fast", "-threads", "2",
    "-c:a", "aac", "-map_metadata", "-1",
    ...(format === "mp4" ? ["-ar", "48000", "-ac", "2", "-movflags", "+faststart"] : []),
    clip,
  ], signal);
  await encode([...input(clip), "-vf", `select=eq(n\\,${stillFrame})`, "-frames:v", "1", "-q:v", "2", jpg], signal);
  const [image, video] = await Promise.all([readFile(jpg), readFile(clip)]);
  return { jpg, image, video, stillFrame };
}

export async function renderLive(source: FileItem, dir: string, start: number, duration: number, still: number, title: string, signal: AbortSignal) {
  const { jpg, image, video, stillFrame } = await renderStillClip(source, dir, start, duration, still, "mov", signal);
  const identifier = randomUUID().toUpperCase();
  const mov = join(dir, "live-photo.mov");
  await writeFile(jpg, tagJpeg(image, identifier));
  await writeFile(mov, tagMovie(video, identifier, stillFrame / 30));
  const name = title + " - Live Photo";
  const archive = await zip(dir, "live-photo.zip", [
    { path: jpg, name: name + ".jpg", mime: "image/jpeg" },
    { path: mov, name: name + ".mov", mime: "video/quicktime" },
  ], signal, liveImport + "\n\nImpor dan pemutaran di iPhone belum diuji pada perangkat fisik.\n");
  return { ...archive, name: name + ".zip" };
}

export async function renderMotionPhoto(source: FileItem, dir: string, start: number, duration: number, still: number, title: string, signal: AbortSignal): Promise<FileItem> {
  const { image, video, stillFrame } = await renderStillClip(source, dir, start, duration, still, "mp4", signal);
  if (image.readUInt16BE(0) !== 0xffd8) throw new Error("Foto utama bukan JPEG.");
  const timestamp = Math.round(stillFrame * 1_000_000 / 30);
  const xmp = Buffer.from(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
      xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"
      xmlns:MiCamera="http://ns.xiaomi.com/photos/1.0/camera/"
      xmlns:Container="http://ns.google.com/photos/1.0/container/"
      xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
      GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1" GCamera:MotionPhotoPresentationTimestampUs="${timestamp}"
      GCamera:MicroVideoVersion="1" GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${video.length}" GCamera:MicroVideoPresentationTimestampUs="${timestamp}"
      MiCamera:XMPMeta="&lt;?xml version='1.0' encoding='UTF-8' standalone='yes' ?&gt;">
      <Container:Directory><rdf:Seq>
        <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Length="0" Item:Padding="0"/></rdf:li>
        <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${video.length}"/></rdf:li>
      </rdf:Seq></Container:Directory>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>`);
  // EXIF IFD0 identifies the software without copying camera, location, or timestamps.
  const software = ascii("Simpatik\0");
  const exif = bytes(ascii("Exif\0\0MM"), word(42), uint(8), word(1),
    word(0x0131), word(2), uint(software.length), uint(26), uint(0), software);
  const path = join(dir, "motion-photo.jpg");
  await writeFile(path, bytes(image.subarray(0, 2), word(0xffe1), word(exif.length + 2), exif,
    word(0xffe1), word(xmp.length + 2), xmp, image.subarray(2), video), { signal });
  return { path, name: `MVIMG_${title}.MP.jpg`, mime: "image/jpeg" };
}
