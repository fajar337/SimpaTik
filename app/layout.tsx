import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Simpatik · Downloader TikTok",
  description: "Periksa tautan TikTok publik dan unduh video, foto, atau audio.",
};

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="id"><body>{children}</body></html>;
}
