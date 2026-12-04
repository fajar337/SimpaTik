"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { liveImport, type Output, type Post, type Quality, type VideoOption } from "../lib/types";

async function send<T>(url: string, payload: object): Promise<T> {
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "Server tidak dapat merespons. Coba lagi.");
  return data;
}

function message(error: unknown) {
  return error instanceof Error && error.message !== "Failed to fetch"
    ? error.message : "Koneksi terputus. Periksa jaringan dan coba lagi.";
}

function resolution(video: VideoOption) {
  return `${Math.min(video.width, video.height)}p`;
}

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export default function Home() {
  const [link, setLink] = useState("");
  const [post, setPost] = useState<Post>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const result = useRef<HTMLElement>(null);

  useEffect(() => {
    if (post) result.current?.focus();
  }, [post]);

  async function check(event: FormEvent) {
    event.preventDefault();
    if (checking) return;
    setChecking(true);
    setError("");
    setPost(undefined);
    try { setPost(await send<Post>("/api/post", { url: link })); }
    catch (error) { setError(message(error)); }
    finally { setChecking(false); }
  }

  async function paste() {
    setError("");
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) setError("Papan klip kosong. Salin tautan dari TikTok terlebih dahulu.");
      else setLink(text.trim());
    } catch {
      setError("Tempel dari papan ketik atau tekan lama pada kolom tautan.");
    }
    input.current?.focus();
  }

  return (
    <>
      <header className="site-header">
        <div className="shell flex items-center justify-between gap-4">
          <a className="wordmark" href="/" aria-label="Simpatik, halaman awal">
            <span className="brand-icon" aria-hidden="true"><span /></span>
            Simpa<span>tik</span>
          </a>
          <a className="guide-link" href="#panduan">Panduan format <span aria-hidden="true">↓</span></a>
        </div>
      </header>

      <main className="shell">
        <div className="hero">
          <div className="hero-copy">
            <h1>Unduh dari<br />TikTok<span>.</span></h1>
            <p>Tempel tautan postingan publik untuk melihat pratinjau dan menyimpan video, foto, atau audionya.</p>
          </div>
          <form className="link-form" onSubmit={check} noValidate>
            <label htmlFor="tiktok-url">Tempel tautan TikTok</label>
            <div className="input-group">
              <input ref={input} id="tiktok-url" type="url" inputMode="url" autoComplete="off" autoCapitalize="none"
                placeholder="https://www.tiktok.com/…" value={link} maxLength={2000} disabled={checking} required
                aria-invalid={error.startsWith("Tautan salah") || undefined} aria-describedby={error ? "link-error" : "link-hint"}
                onChange={event => { setLink(event.target.value); setError(""); }} />
              <button type="button" className="paste" onClick={paste} disabled={checking}>Tempel</button>
            </div>
            <button type="submit" className="check" disabled={checking}>
              {checking ? "Memeriksa tautan…" : "Cek Link"}
              {checking ? <span className="spinner" aria-hidden="true" /> : <span aria-hidden="true">→</span>}
            </button>
            <p id="link-hint">{checking ? "Mengambil pratinjau dan memeriksa kualitas file." : "Tautan biasa dan tautan pendek didukung."}</p>
            {checking && <p className="sr-only" role="status">Mengambil pratinjau dan memeriksa kualitas file.</p>}
            {error && <p className="form-error" id="link-error" role="alert">{error}</p>}
          </form>
        </div>

        {post && <section className="result surface" ref={result} tabIndex={-1} aria-label="Pratinjau postingan">
          <Result key={post.token} post={post} />
        </section>}

        <section className="format-guide" id="panduan" aria-labelledby="guide-title">
          <h2 id="guide-title">Panduan format</h2>
          <dl>
            <div><dt>Video <span>MP4</span></dt><dd>Resolusi mengikuti file TikTok.</dd></div>
            <div><dt>Foto <span>ZIP</span></dt><dd>Simpan satu foto atau satukan beberapa foto.</dd></div>
            <div><dt>Audio <span>M4A</span></dt><dd>Gunakan suara asli jika tersedia.</dd></div>
            <div><dt>Foto bergerak <span>MVIMG / ZIP</span></dt><dd>Satu JPG untuk Motion Photo Android atau ZIP untuk Live Photo iPhone.</dd></div>
          </dl>
        </section>
      </main>
      <footer className="shell footer">Simpatik <span>Unduh konten yang kamu punya izin untuk simpan.</span></footer>
    </>
  );
}

type MotionFormat = "motion" | "live";
type Action = "audio" | "video-sd" | "zip" | "slideshow" | MotionFormat;
const status: Record<Action, string> = {
  audio: "Menyiapkan audio…", "video-sd": "Menyiapkan video SD…", zip: "Mengemas foto ke ZIP…",
  slideshow: "Menyusun foto dan lagu menjadi MP4…", live: "Membuat pasangan JPG dan MOV…",
  motion: "Membuat foto bergerak MVIMG…",
};
const readyMessage: Record<Action, string> = {
  audio: "Audio M4A siap diunduh.", "video-sd": "Video SD siap diunduh.", zip: "ZIP foto siap diunduh.",
  slideshow: "MP4 foto dengan lagu siap diunduh.", live: "ZIP Live Photo siap diunduh.",
  motion: "Foto bergerak MVIMG siap diunduh.",
};

function Result({ post }: { post: Post }) {
  const [quality, setQuality] = useState<Quality>("sd");
  const [indices, setIndices] = useState(post.kind === "photo" ? post.photos.map(photo => photo.index) : []);
  const [pending, setPending] = useState<Action>();
  const [ready, setReady] = useState("");
  const [captionOpen, setCaptionOpen] = useState(false);
  const [error, setError] = useState("");
  const [audio, setAudio] = useState<Output>();
  const [videoSd, setVideoSd] = useState<Output>();
  const [archive, setArchive] = useState<Output>();
  const [slideshow, setSlideshow] = useState<Output>();
  const [liveSource, setLiveSource] = useState<string>();
  const [live, setLive] = useState<{ output: Output; format: MotionFormat }>();
  const editor = useRef<HTMLDivElement>(null);
  const video = post.kind === "video" ? post.hd ?? post.sd : undefined;
  const photos = post.kind === "photo" ? post.photos : [];
  const longCaption = post.title.length > 140;
  const caption = longCaption && !captionOpen
    ? Array.from(post.title).slice(0, 135).join("").replace(/\s+\S*$/, "") + "…"
    : post.title;
  const hdCount = photos.filter(photo => photo.hd).length;
  const eligible = photos.filter(photo => quality === "sd" || photo.hd);

  useEffect(() => {
    if (liveSource) editor.current?.focus();
  }, [liveSource]);

  async function process(action: Action, values: object, complete: (out: Output) => void) {
    if (pending) return;
    setPending(action);
    setError("");
    setReady("");
    try {
      complete(await send<Output>("/api/process", { token: post.token, action, ...values }));
      setReady(readyMessage[action]);
    }
    catch (error) { setError(message(error)); }
    finally { setPending(undefined); }
  }

  function updateSelection(next: number[], nextQuality = quality) {
    setIndices(next);
    setQuality(nextQuality);
    setArchive(undefined);
    setSlideshow(undefined);
    setLiveSource(undefined);
    setLive(undefined);
    setError("");
    setReady("");
  }

  return (
    <>
      <div className={video ? "result-grid" : "photo-result"}>
        {video && <div className="video-preview">
          <video controls playsInline preload="metadata" poster={post.cover} src={video.url} aria-label="Pratinjau video TikTok" />
        </div>}
        <div className="result-details">
          <p className="media-type">{post.kind === "video" ? "Video" : `${photos.length} foto`}{post.duration ? ` · ${clock(post.duration)}` : ""}</p>
          <h2 id="caption">{caption}</h2>
          {post.author && <p className="author">@{post.author}</p>}
          {longCaption && <button type="button" className="caption-toggle" aria-controls="caption" aria-expanded={captionOpen}
            onClick={() => setCaptionOpen(current => !current)}>
            {captionOpen ? "Ringkas keterangan" : "Lihat keterangan lengkap"}
          </button>}
          {post.kind === "video" && <div className="actions">
            {post.sd ? <a className="button solid" href={post.sd.download}>Download Video SD · {resolution(post.sd)}</a>
              : videoSd ? <a className="button" href={videoSd.download}>Unduh Video SD · 480p</a>
                : <button className="button" disabled={Boolean(pending)}
                  onClick={() => void process("video-sd", {}, setVideoSd)}>Download Video SD · 480p</button>}
            {post.hd ? <a className={`button ${post.sd ? "" : "solid"}`} href={post.hd.download}>Download HD · {resolution(post.hd)}</a>
              : <button className="button" disabled>HD tidak tersedia</button>}
          </div>}
        </div>
      </div>

      {post.kind === "photo" && <>
        <div className="photo-toolbar">
          <fieldset disabled={Boolean(pending)}>
            <legend>Kualitas foto</legend>
            <div className="quality">
              <label><input type="radio" name="quality" checked={quality === "sd"}
                onChange={() => updateSelection(indices, "sd")} /> SD</label>
              <label><input type="radio" name="quality" checked={quality === "hd"} disabled={!hdCount}
                onChange={() => updateSelection(indices.filter(index => photos[index].hd), "hd")} /> HD</label>
            </div>
          </fieldset>
          <div className="selection-tools">
            <span aria-live="polite">{indices.length} dipilih</span>
            <button type="button" className="button" disabled={Boolean(pending)}
              onClick={() => updateSelection(indices.length === eligible.length ? [] : eligible.map(photo => photo.index))}>
              {indices.length === eligible.length ? "Batal pilih semua" : quality === "hd" ? "Pilih semua HD" : "Pilih semua"}
            </button>
          </div>
        </div>
        {!hdCount && <p className="muted">HD tidak tersedia untuk postingan ini.</p>}
        <ol className="photo-grid">
          {photos.map(photo => {
            const download = quality === "hd" ? photo.hd : photo.sd;
            return <li key={photo.index}>
              <label className="photo-choice">
                <input type="checkbox" checked={indices.includes(photo.index)} disabled={!download || Boolean(pending)}
                  onChange={event => updateSelection(event.target.checked ? [...indices, photo.index] : indices.filter(index => index !== photo.index))} />
                <img src={photo.url} alt="" loading={photo.index < 4 ? "eager" : "lazy"} width={240} height={290} />
                <span>Foto {String(photo.index + 1).padStart(2, "0")}</span>
              </label>
              {download ? <a className="photo-download" href={download} aria-label={`Unduh foto ${photo.index + 1} ${quality.toUpperCase()}`}>Unduh {quality.toUpperCase()}</a>
                : <span className="photo-download muted">HD tidak tersedia</span>}
            </li>;
          })}
        </ol>
        <div className="actions">
          {archive ? <a className="button solid" href={archive.download}>Unduh ZIP</a>
            : <button className="button solid" disabled={!indices.length || Boolean(pending)}
              onClick={() => void process("zip", { indices, quality }, setArchive)}>Siapkan ZIP foto pilihan</button>}
          {post.audio && !slideshow && <button className="button" disabled={!indices.length || Boolean(pending)}
            onClick={() => void process("slideshow", { indices, quality }, setSlideshow)}>Download Foto + Lagu (MP4)</button>}
        </div>
      </>}

      {slideshow && <section className="slideshow">
        <h3>Foto dengan lagu siap</h3>
        <video controls playsInline preload="metadata" src={slideshow.url} aria-label="Pratinjau foto dengan lagu" />
        <a className="button solid" href={slideshow.download}>Unduh MP4 foto dengan lagu</a>
      </section>}

      <div className="actions secondary-actions">
        {post.audio ? audio ? <a className="button" href={audio.download}>Unduh Audio · M4A</a>
          : <button className="button" disabled={Boolean(pending)} onClick={() => void process("audio", {}, setAudio)}>Download Audio · M4A</button>
          : <p className="muted">Audio tidak tersedia.</p>}
        {(video || slideshow || (post.kind === "photo" && post.audio)) && <button type="button" className="button"
          disabled={Boolean(pending) || (post.kind === "photo" && !indices.length)}
          onClick={() => {
            if (liveSource) { setLiveSource(undefined); return; }
            setLive(undefined);
            const source = video ?? slideshow;
            if (source) setLiveSource(source.url);
            else void process("slideshow", { indices, quality }, out => { setSlideshow(out); setLiveSource(out.url); });
          }} aria-expanded={Boolean(liveSource)}>
          {liveSource ? "Tutup penyunting cuplikan" : "Buat foto bergerak"}
        </button>}
      </div>

      {liveSource && <div className="live-editor" ref={editor} tabIndex={-1}>
        <ClipEditor source={liveSource} busy={Boolean(pending)} onRender={(format, start, duration, still) => {
          setLive(undefined);
          void process(format, { source: liveSource.split("/").at(-1), start, duration, still },
            output => setLive({ output, format }));
        }} />
        {live && <a className="button solid" href={live.output.download}>
          {live.format === "motion" ? "Unduh MVIMG · JPG" : "Unduh Live Photo · ZIP"}
        </a>}
        <details>
          <summary>Cara membuka MVIMG</summary>
          <p>Simpan file JPG di Windows atau pindahkan file aslinya ke Android. Untuk memutar gerakannya, gunakan aplikasi yang mendukung Motion Photo.</p>
        </details>
        <details>
          <summary>Cara impor ke Foto iPhone</summary>
          <p>{liveImport} Impor dan pemutaran di iPhone belum diuji pada perangkat fisik.</p>
        </details>
      </div>}
      <div className="processing" aria-live="polite">
        {pending && <p><span className="spinner" aria-hidden="true" />{status[pending]}</p>}
        {ready && <p>{ready}</p>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

function ClipEditor({ source, busy, onRender }: {
  source: string; busy: boolean; onRender: (format: MotionFormat, start: number, duration: number, still: number) => void;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const stopAt = useRef<number | null>(null);
  const [total, setTotal] = useState(0);
  const [start, setStart] = useState(0);
  const [length, setLength] = useState(3);
  const [frame, setFrame] = useState(1);
  const [previewError, setPreviewError] = useState("");
  const ready = total >= 0.5;
  const maxLength = Math.min(3, total - start);
  const maxFrame = Math.max(0, Math.floor(length * 30 - 1) / 30);
  function seek(time: number) {
    stopAt.current = null;
    if (player.current) { player.current.pause(); player.current.currentTime = time; }
  }
  return <>
    <h3>Pilih cuplikan foto bergerak</h3>
    <div className="editor-grid">
      <video ref={player} src={source} playsInline preload="metadata" aria-label="Pratinjau frame utama"
        onError={() => setPreviewError("Pratinjau cuplikan tidak dapat dimuat. Cek ulang tautannya.")}
        onLoadedMetadata={event => {
          const duration = event.currentTarget.duration;
          if (!Number.isFinite(duration)) return;
          const initial = Math.min(3, Math.floor(duration * 100) / 100);
          setTotal(duration);
          setLength(initial);
          const middle = Math.max(0, Math.floor(initial * 15) / 30);
          setFrame(middle);
          seek(middle);
        }}
        onTimeUpdate={event => {
          if (stopAt.current !== null && event.currentTarget.currentTime >= stopAt.current) seek(start + frame);
        }}
        onEnded={() => seek(start + frame)} />
      <div className="clip-controls">
        {previewError && <p className="error" role="alert">{previewError}</p>}
        {!ready && !previewError && <p role="status">{total ? "Video terlalu pendek untuk foto bergerak." : "Memuat cuplikan…"}</p>}
        <fieldset disabled={!ready || busy}>
          <label>Awal cuplikan <output>{start.toFixed(2)} dtk</output>
            <input type="range" min="0" max={Math.max(0, total - length)} step="0.01" value={start}
              onChange={event => { const value = Number(event.target.value); setStart(value); seek(value + frame); }} />
          </label>
          <label>Panjang cuplikan <output>{length.toFixed(2)} dtk</output>
            <input type="range" min="0.5" max={Math.max(0.5, maxLength)} step="0.01" value={length}
              onChange={event => {
                const value = Number(event.target.value);
                const nextFrame = Math.min(frame, Math.max(0, Math.floor(value * 30 - 1) / 30));
                setLength(value); setFrame(nextFrame); seek(start + nextFrame);
              }} />
          </label>
          <label>Foto utama <output>{frame.toFixed(2)} dtk</output>
            <input type="range" min="0" max={maxFrame} step={1 / 30} value={frame}
              onChange={event => { const value = Number(event.target.value); setFrame(value); seek(start + value); }} />
          </label>
        </fieldset>
        <div className="actions">
          <button type="button" className="button" disabled={!ready || busy} onClick={() => {
            const video = player.current;
            if (!video) return;
            setPreviewError("");
            video.currentTime = start;
            stopAt.current = start + length;
            void video.play().catch(() => setPreviewError("Cuplikan gagal diputar. Coba lagi."));
          }}>Putar cuplikan</button>
          <button type="button" className="button solid" disabled={!ready || busy} onClick={() => onRender("motion", start, length, frame)}>Buat MVIMG · JPG</button>
          <button type="button" className="button" disabled={!ready || busy} onClick={() => onRender("live", start, length, frame)}>Buat Live Photo iPhone · ZIP</button>
        </div>
      </div>
    </div>
  </>;
}
