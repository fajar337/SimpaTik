import { lookup } from "node:dns/promises";
import { request } from "node:https";
import type { IncomingMessage } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import ipaddr from "ipaddr.js";

export class InputError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const postHosts = new Set(["tiktok.com", "www.tiktok.com", "m.tiktok.com"]);
const shortHosts = new Set(["vm.tiktok.com", "vt.tiktok.com"]);
const mediaDomains = ["tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com", "tiktokcdn-in.com", "tiktokv.com", "muscdn.com", "byteoversea.com", "ibytedtos.com"];
const postPath = /^\/@[^/]+\/(?:video|photo)\/\d{10,25}\/?$/;
const idPath = /^\/(?:@\/)?(?:video|photo)\/\d{10,25}\/?$/;
const legacyPath = /^\/(?:v|share\/(?:video|photo))\/\d{10,25}(?:\.html)?\/?$/;
const shortPath = /^\/(?:t\/)?[A-Za-z0-9_-]{3,32}\/?$/;

function httpsOnly(url: URL) {
  return url.protocol === "https:" && !url.username && !url.password && !url.port;
}

function tiktokLink(url: URL) {
  return httpsOnly(url) && (
    (postHosts.has(url.hostname) && (postPath.test(url.pathname) || idPath.test(url.pathname) || legacyPath.test(url.pathname) || (url.pathname.startsWith("/t/") && shortPath.test(url.pathname)))) ||
    (shortHosts.has(url.hostname) && shortPath.test(url.pathname))
  );
}

export function mediaUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || !value) return;
  try {
    const url = new URL(value, "https://www.tikwm.com");
    if (isMedia(url)) return url;
  } catch { /* Penyedia kadang mengembalikan kolom media kosong. */ }
}

function isMedia(url: URL) {
  return httpsOnly(url) && (
    (["www.tikwm.com", "tikwm.com"].includes(url.hostname) && url.pathname.startsWith("/video/media/")) ||
    mediaDomains.some(domain => url.hostname === domain || url.hostname.endsWith("." + domain))
  );
}

async function open(url: URL, signal: AbortSignal, apiKey?: string) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(url, {
      signal, agent: false,
      headers: {
        "User-Agent": "Mozilla/5.0", "Accept-Encoding": "identity",
        ...(apiKey ? { "x-tikwmapi-key": apiKey } : {}),
      },
      lookup(hostname, options, callback) {
        lookup(hostname, { all: true, family: options.family || 0 }).then(addresses => {
          const publicAddresses = addresses.filter(({ address }) => ipaddr.process(address).range() === "unicast");
          const first = publicAddresses[0];
          if (!first) return callback(new Error("Alamat tujuan diblokir."), "", 0);
          if (options.all) callback(null, publicAddresses);
          else callback(null, first.address, first.family);
        }).catch(error => callback(error, "", 0));
      },
    }, resolve);
    req.once("error", reject);
    req.end();
  });
}

async function follow(initial: URL, allowed: (url: URL) => boolean, signal: AbortSignal) {
  let url = initial;
  for (let hop = 0; hop <= 5; hop++) {
    if (!allowed(url)) throw new InputError("Tujuan pengalihan tidak diizinkan.");
    const response = await open(url, signal);
    if (![301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) return { response, url };
    const target = response.headers.location;
    response.destroy();
    if (!target) break;
    url = new URL(target, url);
    if (allowed === tiktokLink && httpsOnly(url) && postHosts.has(url.hostname) && url.pathname === "/") {
      throw new InputError("Tautan pendek tidak mengarah ke postingan TikTok. Tautan mungkin sudah kedaluwarsa.", 404);
    }
    if (allowed === tiktokLink && (postPath.test(url.pathname) || idPath.test(url.pathname)) && allowed(url)) {
      return { response: undefined, url };
    }
  }
  throw new InputError("Tautan pendek TikTok tidak dapat dibuka.", 404);
}

export async function normalizePost(value: unknown, signal: AbortSignal) {
  let url: URL;
  try {
    if (typeof value !== "string" || value.length > 2000) throw new Error();
    url = new URL(value.trim());
    if (!tiktokLink(url)) throw new Error();
  } catch {
    throw new InputError("Tautan salah. Tempel tautan video atau foto dari TikTok.");
  }
  if (!postPath.test(url.pathname) && !idPath.test(url.pathname) && !legacyPath.test(url.pathname)) {
    const resolved = await follow(url, tiktokLink, signal);
    resolved.response?.destroy();
    url = resolved.url;
    if (!postPath.test(url.pathname) && !idPath.test(url.pathname) && !legacyPath.test(url.pathname)) {
      throw new InputError("Tautan pendek tidak mengarah ke postingan TikTok yang tersedia.", 404);
    }
  }
  const canonical = new URL("https://www.tiktok.com");
  canonical.pathname = url.pathname;
  return canonical.href;
}

export async function getMedia(url: URL, signal: AbortSignal) {
  const { response } = await follow(url, isMedia, signal);
  if (!response || response.statusCode !== 200) {
    response?.destroy();
    throw new InputError("File dari TikTok tidak dapat diunduh. Coba cek ulang tautannya.", 502);
  }
  return response;
}

export async function getProvider(post: string, signal: AbortSignal) {
  const apiKey = process.env.TIKWM_API_KEY?.trim();
  const endpoint = new URL(apiKey ? "https://api.tikwmapi.com/" : "https://www.tikwm.com/api/");
  endpoint.search = new URLSearchParams({ url: post, hd: "1" }).toString();
  let response = await open(endpoint, signal, apiKey);
  for (const wait of [1800, 3600]) {
    if (![429, 502, 503, 504].includes(response.statusCode ?? 0)) break;
    const retryAfter = response.headers["retry-after"];
    const seconds = Number(retryAfter);
    const retryMs = retryAfter && !Number.isFinite(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1000;
    if (retryMs > 10_000) break;
    response.destroy();
    await delay(Math.max(wait, retryMs || 0), undefined, { signal });
    response = await open(endpoint, signal, apiKey);
  }
  if (response.statusCode !== 200) {
    console.error("TikWM request failed", { status: response.statusCode, authenticated: Boolean(apiKey) });
    response.destroy();
    if (apiKey && [401, 403].includes(response.statusCode ?? 0)) {
      throw new InputError("Kunci API TikWM di server ditolak.", 502);
    }
    if (response.statusCode === 429) {
      throw new InputError("Batas permintaan TikWM tercapai. Coba lagi nanti.", 503);
    }
    throw new InputError("Penyedia TikTok sedang sibuk. Coba lagi sebentar.", 502);
  }
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of response) {
    length += chunk.length;
    if (length > 1024 * 1024) throw new Error("Respons TikWM terlalu besar.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    code: number | string;
    msg?: string;
    data?: {
      title?: string; duration?: number; cover?: string; author?: { unique_id?: string };
      play?: string; wmplay?: string; hdplay?: string; images?: string[];
      music?: string; music_info?: { play?: string };
    };
  };
}
