# Simpatik

Downloader TikTok berbahasa Indonesia untuk postingan publik. Frontend dan API menggunakan Next.js, TypeScript, dan Tailwind CSS. FFmpeg memproses audio, slideshow, dan cuplikan Live Photo.

## Menjalankan

Gunakan Node.js LTS versi 22 atau lebih baru. Jalankan perintah berikut dari folder proyek, lalu buka [localhost:3000](http://localhost:3000).

```sh
npm ci
npm run dev
```

Untuk menjalankan build produksi, gunakan dua perintah berikut.

```sh
npm run build
npm start
```

Jika Windows memakai instalasi npm global yang rusak, gunakan npm yang dibundel bersama Node.js. Pada instalasi Node.js yang menyertakan npm, PowerShell dapat menjalankannya dengan perintah berikut. Gunakan `ci` sebagai pengganti `run dev` jika dependensi belum terpasang.

```powershell
$npmCli = Join-Path (Split-Path (Get-Command node).Source) 'node_modules/npm/bin/npm-cli.js'
node $npmCli run dev
```

FFmpeg dan FFprobe terpasang bersama dependensi npm pada Windows x64, macOS x64/ARM64, dan Linux x64/ARM64. Jika menggunakan biner lain, salin `.env.example` ke `.env.local` dan isi `FFMPEG_PATH` serta `FFPROBE_PATH` dengan path absolut. FFmpeg perlu mendukung libx264 dan AAC.

## Konfigurasi TikWM

Konfigurasi bawaan memakai endpoint publik `GET https://www.tikwm.com/api/?url=…&hd=1`. Endpoint itu mengembalikan JSON untuk video dan carousel publik dalam pengujian. Jika punya akun TikWM API, salin `.env.example` ke `.env.local` dan isi `TIKWM_API_KEY` dengan kunci dari dasbor. Server akan menggunakan endpoint berautentikasi `GET https://api.tikwmapi.com/`. Kunci hanya dibaca di server. [Dokumentasi TikWM API](https://tikwmapi.com/docs.html)

Server memeriksa host TikTok, tujuan setiap pengalihan, dan alamat CDN sebelum mengunduh. File sementara pemrosesan dibersihkan setelah hasil siap atau proses gagal. Hasil serta sumber pratinjau disimpan pada satu proses Node.js dan dihapus setelah 20 menit sesi tidak dipakai. Jika proses berhenti mendadak, file sementara yang tersisa berada dalam folder `simpantik-*` di direktori temporer sistem.

## Kualitas dan Live Photo

Nama unduhan mengikuti judul atau caption postingan tanpa hashtag. Video dan foto memakai penanda SD atau HD, dan foto tetap memiliki nomor sesuai urutan.

- Video HD tersedia jika salah satu sumber yang dapat diunduh memiliki sisi pendek minimal 720 piksel. Resolusi dibaca dari file. Jika sumber hanya beresolusi HD, video SD dibuat dengan sisi pendek 480 piksel.
- Jika sumber HD memakai codec seperti HEVC, FFmpeg menyiapkan MP4 H.264 dengan resolusi sumber agar dapat diputar di lebih banyak pemutar. Nama file SD dan HD dibedakan.
- Untuk foto, HD berarti file asli dari TikWM dengan sisi pendek minimal 720 piksel. Jika sumber memenuhi ambang itu, versi SD dibuat sebagai JPEG dengan sisi pendek 480 piksel. Jika sumbernya lebih kecil, HD dinonaktifkan dan unduhan SD mempertahankan file sumber. Ekstensi mengikuti hasil unduhan.
- Foto di ZIP dan slideshow mengikuti urutan postingan. API yang diuji tidak menyediakan waktu per foto, sehingga slideshow membagi durasi audio merata, dengan pembulatan ke frame. Untuk satu foto, foto tampil sepanjang audio.
- ZIP Live Photo berisi JPG dan MOV dengan ID pasangan yang sama dan trek metadata untuk waktu foto utama. Untuk mengimpor, alur ini menggunakan Mac dengan aplikasi Foto. Ekstrak ZIP, pilih **File → Impor**, lalu pilih kedua file bersamaan. Aktifkan Foto iCloud di Mac dan iPhone dengan Akun Apple yang sama. Impor dan pemutaran hasil aplikasi ini di iPhone **belum diuji pada perangkat fisik**. [Struktur Live Photo menurut Apple](https://developer.apple.com/videos/play/wwdc2016/501/?time=1767) · [Impor pasangan di Foto Mac](https://github.com/Ariesshin/live-photo#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B) · [Sinkronisasi Foto iCloud](https://support.apple.com/guide/photos/get-started-pht23b129fed/mac)
- **Buat foto bergerak → Buat MVIMG · JPG** menghasilkan satu file `MVIMG_<judul>.MP.jpg` yang dapat diunduh di Windows. File berisi foto utama, metadata XMP, dan klip MP4 dengan audio jika tersedia. Pemutaran gerakan memerlukan penampil yang mendukung Motion Photo. [Spesifikasi Motion Photo Android](https://developer.android.com/media/platform/motion-photo-format)

## Pengujian

```sh
npm run typecheck
npm test
npm run test:tiktok
```

Jalankan server sebelum `npm run test:tiktok`. Uji ini memakai tautan publik dan memerlukan akses internet. Untuk port lain, berikan alamat server, misalnya `npm run test:tiktok -- http://localhost:3100`.

Build produksi, pemeriksaan tipe, dan uji lokal lulus. Uji lokal mencakup ekstraksi audio dari video, slideshow MP4, respons byte-range, serta pembacaan kembali ID pasangan dan posisi trek waktu Live Photo.

Uji dengan TikTok asli lulus untuk video 576×1024 dan 720×1280, carousel empat foto dengan lagu, tautan pendek `vt.tiktok.com`, domain yang salah, dan postingan yang tidak ditemukan. Uji unduhan mencakup M4A, foto SD/HD, ZIP foto pilihan dan semua foto, MP4 dengan satu atau beberapa foto, serta ZIP Live Photo dari video dan slideshow.

Chrome diuji pada lebar desktop dan 390 piksel, termasuk navigasi Tab dan Enter, pratinjau video dan foto, pemilihan kualitas, dan penyunting cuplikan Live Photo.

Unduhan MVIMG diuji melalui Chrome di Windows dan API untuk video serta carousel publik. Metadata waktu foto utama dan MP4 tertanam berhasil dibaca kembali. Pemutaran file pada perangkat Android fisik belum diuji.

Penolakan kunci TikWM berautentikasi sudah diuji. Akses dengan kunci yang valid belum diuji. Pesan khusus privat atau terhapus bergantung pada detail yang dikembalikan TikWM.
