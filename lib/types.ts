export type Quality = "sd" | "hd";

export type VideoOption = {
  url: string;
  download: string;
  width: number;
  height: number;
};

export type PhotoOption = {
  index: number;
  url: string;
  sd: string;
  hd?: string;
};

export type Post = {
  token: string;
  title: string;
  author: string;
  cover?: string;
  duration?: number;
  audio: boolean;
} & (
  | { kind: "video"; sd?: VideoOption; hd?: VideoOption }
  | { kind: "photo"; photos: PhotoOption[] }
);

export type Output = { url: string; download: string };

export const liveImport =
  "Alur ini memerlukan Mac dengan aplikasi Foto. Ekstrak ZIP, buka Foto, lalu pilih File > Impor dan pilih JPG dan MOV bersamaan. Aktifkan Foto iCloud di Mac dan iPhone dengan Akun Apple yang sama.";
