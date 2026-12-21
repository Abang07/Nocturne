// Sumber musik: scraper langsung YouTube Music (berbasis auralys.mjs), tanpa library ytmusic-api.
// Menyediakan: yt.searchSongs(q), yt.searchVideos(q), getAudio(videoId) -> { url, mimeType, expireEpoch, ... }
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");

const YTM = "https://music.youtube.com";
const WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
const VISIONOS_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
export const STREAM_UA = "okhttp/5.5.0";
const SONGS = "EgWKAQIIAWoMEA4QChADEAQQCRAF";
const VIDEOS = "EgWKAQIQAWoMEA4QChADEAQQCRAF";

async function fetchRetry(url, opts = {}, retries = 3) {
  let last;
  for (let i = 0; i < retries; i++) {
    try { return await fetch(url, { ...opts, signal: opts.signal ?? AbortSignal.timeout(15000) }); }
    catch (e) { last = e; if (i < retries - 1) await new Promise(r => setTimeout(r, 500 * (i + 1))); }
  }
  throw last;
}

const cookiesOf = h => typeof h.getSetCookie === "function"
  ? h.getSetCookie().map(c => c.split(";")[0]).filter(Boolean).join("; ")
  : (h.get("set-cookie") || "").split(/,(?=\s*[^;=,\s]+=)/).map(c => c.split(";")[0].trim()).filter(Boolean).join("; ");

function extractYtcfg(html) {
  const merged = {}, marker = "ytcfg.set(";
  let idx = 0;
  while ((idx = html.indexOf(marker, idx)) !== -1) {
    let start = idx + marker.length;
    while (start < html.length && /\s/.test(html[start])) start++;
    if (html[start] !== "{") { idx = start; continue; }
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (esc) esc = false;
      else if (ch === "\\") { if (inStr) esc = true; }
      else if (ch === '"') inStr = !inStr;
      else if (!inStr) {
        if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) { end = i + 1; break; }
      }
    }
    if (end !== -1) { try { Object.assign(merged, JSON.parse(html.slice(start, end))); } catch {} idx = end; }
    else idx = start + 1;
  }
  if (!merged.INNERTUBE_CONTEXT?.client) throw new Error("Gagal membaca konfigurasi YouTube Music");
  return merged;
}

async function loadSession() {
  const res = await fetchRetry(`${YTM}/`, { headers: { accept: "text/html,*/*;q=0.8", "accept-language": "en-US,en;q=0.9", "user-agent": WEB_UA } });
  if (!res.ok) throw new Error(`GET ${YTM}/ HTTP ${res.status}`);
  const cookie = cookiesOf(res.headers);
  return { ytcfg: extractYtcfg(await res.text()), cookie, at: Date.now() };
}

let sess = null, sessP = null;
async function getSession(force = false) {
  if (!force && sess && Date.now() - sess.at < 20 * 60e3) return sess;
  sessP ||= loadSession().then(s => (sess = s)).finally(() => (sessP = null));
  return sessP;
}

function webClient(ytcfg) {
  const c = ytcfg.INNERTUBE_CONTEXT.client;
  return {
    clientName: c.clientName || "WEB_REMIX",
    clientVersion: ytcfg.INNERTUBE_CONTEXT_CLIENT_VERSION || c.clientVersion || "1.20260707.12.00",
    gl: c.gl || "US", hl: c.hl || "en",
    visitorData: ytcfg.VISITOR_DATA || c.visitorData || ""
  };
}

const runsText = o => !o ? null : typeof o.simpleText === "string" ? o.simpleText : Array.isArray(o.runs) ? o.runs.map(r => r.text || "").join("") || null : null;
const toSec = t => { const p = String(t).split(":").map(Number); return p.some(n => !Number.isFinite(n)) ? 0 : p.reduce((a, n) => a * 60 + n, 0); };

function parseItem(item) {
  const cols = item.flexColumns || [];
  const col = i => cols[i]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const name = runsText(col(0));
  const nav = item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint;
  const videoId = item.playlistItemData?.videoId || nav?.watchEndpoint?.videoId || col(0)?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId || null;
  const runs = col(1)?.runs || [];
  let artists = runs.filter(r => /^UC/.test(r.navigationEndpoint?.browseEndpoint?.browseId || "")).map(r => r.text.trim());
  if (!artists.length) {
    const r0 = runs.map(r => r.text.trim()).filter(t => t && t !== "•" && !/^(song|video|\d+:\d{2}(:\d{2})?|[\d.,]+\s*[KMB]?\s*(views?|plays?))$/i.test(t));
    if (r0[0]) artists = [r0[0]];
  }
  const dur = runs.map(r => r.text.trim()).find(t => /^\d+:\d{2}(:\d{2})?$/.test(t));
  const thumbs = item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
  return {
    videoId, name,
    artist: { name: artists.join(", ") },
    thumbnails: thumbs,
    duration: dur ? toSec(dur) : 0
  };
}

function parseSearch(data) {
  const sections = data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
  const out = [];
  for (const sec of sections) {
    const list = sec.musicShelfRenderer?.contents || sec.itemSectionRenderer?.contents || [];
    for (const e of list) if (e.musicResponsiveListItemRenderer) out.push(parseItem(e.musicResponsiveListItemRenderer));
  }
  return out.filter(x => x.videoId && x.name);
}

function innerHeaders(s, client) {
  return {
    "content-type": "application/json", accept: "*/*", "accept-language": "en-US,en;q=0.9",
    origin: YTM, referer: `${YTM}/`, "user-agent": WEB_UA, "x-goog-api-format-version": "1",
    "x-youtube-client-name": String(s.ytcfg.INNERTUBE_CONTEXT_CLIENT_NAME ?? 67),
    "x-youtube-client-version": String(client.clientVersion),
    "x-youtube-bootstrap-logged-in": String(Boolean(s.ytcfg.LOGGED_IN)),
    "x-goog-visitor-id": client.visitorData,
    ...(s.cookie ? { cookie: s.cookie } : {})
  };
}

async function search(query, params) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const s = await getSession(attempt > 0);
    const client = webClient(s.ytcfg);
    const res = await fetchRetry(`${YTM}/youtubei/v1/search?prettyPrint=false`, {
      method: "POST", headers: innerHeaders(s, client),
      body: JSON.stringify({ context: { client, request: { internalExperimentFlags: [], useSsl: true }, user: { lockedSafetyMode: false } }, query, ...(params ? { params } : {}) })
    });
    if (res.ok) return parseSearch(await res.json());
    await res.text().catch(() => "");
    if (attempt === 1) throw new Error(`Pencarian YouTube Music gagal (HTTP ${res.status})`);
  }
  return [];
}

function parseRadio(d) {
  const tabs = d?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
  const items = tabs[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];
  const out = [];
  for (const x of items) {
    const r = x.playlistPanelVideoRenderer || x.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
    if (!r?.videoId) continue;
    const runs = r.longBylineText?.runs || [];
    let artists = runs.filter(t => /^UC/.test(t.navigationEndpoint?.browseEndpoint?.browseId || "")).map(t => t.text.trim());
    if (!artists.length) {
      const f = runs.map(t => t.text.trim()).find(t => t && t !== "•");
      if (f) artists = [f];
    }
    out.push({
      videoId: r.videoId,
      name: runsText(r.title),
      artist: { name: artists.join(", ") },
      thumbnails: r.thumbnail?.thumbnails || [],
      duration: r.lengthText ? toSec(runsText(r.lengthText)) : 0
    });
  }
  return out;
}

async function radio(videoId) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const s = await getSession(attempt > 0);
    const client = webClient(s.ytcfg);
    const res = await fetchRetry(`${YTM}/youtubei/v1/next?prettyPrint=false`, {
      method: "POST", headers: innerHeaders(s, client),
      body: JSON.stringify({
        enablePersistentPlaylistPanel: true, tunerSettingValue: "AUTOMIX_SETTING_NORMAL",
        videoId, params: "wAEB", isAudioOnly: true,
        context: { client, user: { lockedSafetyMode: false }, request: { internalExperimentFlags: [], useSsl: true } }
      })
    });
    if (res.ok) return parseRadio(await res.json()).filter(x => x.name);
    await res.text().catch(() => "");
  }
  return [];
}

export const yt = {
  radio,
  searchSongs: q => search(q, SONGS),
  searchVideos: q => search(q, VIDEOS)
};

// ---- audio langsung (client VISIONOS: url polos tanpa signatureCipher) ----
async function player(videoId, attempts = 4) {
  let s = await getSession();
  for (let i = 0; i < attempts; i++) {
    const client = webClient(s.ytcfg);
    try {
      const res = await fetchRetry(`${YTM}/youtubei/v1/player?prettyPrint=false`, {
        method: "POST",
        headers: {
          "content-type": "application/json", accept: "application/json", "accept-language": "en-US,en;q=0.9",
          origin: YTM, "x-origin": YTM, referer: `${YTM}/`, "user-agent": VISIONOS_UA,
          "x-goog-api-format-version": "1", "x-youtube-client-name": "101", "x-youtube-client-version": "0.1",
          "x-goog-visitor-id": client.visitorData, "cache-control": "no-cache",
          ...(s.cookie ? { cookie: s.cookie } : {})
        },
        body: JSON.stringify({
          context: {
            client: { clientName: "VISIONOS", clientVersion: "0.1", osName: "VISION_OS", osVersion: "1.3", deviceMake: "Apple", deviceModel: "RealityDevice14,1", platform: "MOBILE", gl: "US", hl: "en", visitorData: client.visitorData },
            request: { internalExperimentFlags: [], useSsl: true }, user: { lockedSafetyMode: false }
          },
          videoId, contentCheckOk: true, racyCheckOk: true
        })
      });
      if (res.ok) {
        const d = await res.json();
        if (d?.streamingData?.adaptiveFormats?.length) return d;
      } else await res.text().catch(() => "");
    } catch {}
    if (i < attempts - 1) { await new Promise(r => setTimeout(r, 1500 * (i + 1))); s = await getSession(true); }
  }
  return null;
}

const audioCache = new Map();
export async function getAudio(videoId) {
  const hit = audioCache.get(videoId);
  if (hit && hit.expire * 1000 - Date.now() > 120e3) return hit;
  const d = await player(videoId);
  const fm = (d?.streamingData?.adaptiveFormats || []).filter(f => (f.mimeType || "").startsWith("audio/") && f.url);
  // utamakan AAC (mp4) supaya jalan di semua browser; kalau tidak ada, ambil bitrate tertinggi
  const byRate = a => a.sort((x, y) => Number(y.bitrate || 0) - Number(x.bitrate || 0));
  const best = byRate(fm.filter(f => f.mimeType.startsWith("audio/mp4")))[0] || byRate(fm)[0];
  if (!best) return null;
  let expire = 0;
  try { expire = Number(new URL(best.url).searchParams.get("expire")) || 0; } catch {}
  const info = { url: best.url, mimeType: best.mimeType.split(";")[0], contentLength: Number(best.contentLength) || null, expire: expire || Math.floor(Date.now() / 1000) + 1800 };
  audioCache.set(videoId, info);
  if (audioCache.size > 300) audioCache.delete(audioCache.keys().next().value);
  return info;
}
