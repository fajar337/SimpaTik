import type { NextConfig } from "next";

export default {
  poweredByHeader: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  serverExternalPackages: ["@seankit/ffmpeg", "@seankit/ffprobe"],
} satisfies NextConfig;
