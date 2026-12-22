import express from "express";
import cors from "cors";
import { Readable } from "node:stream";
import { yt, getAudio, STREAM_UA } from "./ytsrc.mjs";
import crypto from "crypto";
import fs from "fs";
import dns from "node:dns/promises";
import { once } from "node:events";

const app = express();
const VERCEL = !!process.env.VERCEL;
app.use(cors(), express.json({ limit: "2mb" }));
if (!VERCEL) app.use(express.static(fs.existsSync("public") ? "public" : "."));

// ---- "database" sederhana: file db.json ----
const DB = VERCEL ? "/tmp/db.json" : "db.json"; // di Vercel disk hanya sementara (hilang saat fungsi restart)
const db = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB)) : { users: {}, tokens: {} };
const save = () => { try { fs.writeFileSync(DB, JSON.stringify(db)); } catch {} };
const hash = (p, salt) => crypto.scryptSync(p, salt, 32).toString("hex");
const GCID = process.env.GOOGLE_CLIENT_ID || "";
const prof = (u, un) => ({ name: u.name || u.gname || un, photo: u.photo || "", email: u.email || "", google: !!u.google });
const newToken = un => { const t = crypto.randomBytes(24).toString("hex"); db.tokens[t] = un; save(); return t; };

const song = s => ({ id: s.videoId, title: s.name, artist: s.artist?.name || "", cover: s.thumbnails?.at(-1)?.url?.replace(/=w\d+-h\d+.*$/, "=w300-h300-l90-rj"), duration: s.duration });

// ---- musik ----
// ---- Audius (sumber audio legal, bisa lanjut di background) ----
const AU = "https://api.audius.co/v1", AUAPP = "app_name=MusikKu";
const auSong = t => ({ id: "au_" + t.id, src: "au", title: t.title, artist: t.user?.name || "", cover: t.artwork?.["480x480"] || t.artwork?.["150x150"] || null, duration: t.duration, link: t.permalink ? "https://audius.co" + t.permalink : undefined });
async function audiusSearch(q) {
  try {
    const u = q ? `${AU}/tracks/search?query=${encodeURIComponent(q)}&${AUAPP}` : `${AU}/tracks/trending?${AUAPP}`;
    const r = await (await fetch(u)).json();
    return (r.data || []).filter(t => t.is_streamable !== false).slice(0, 25).map(auSong);
  } catch { return []; }
}
app.get("/api/au/stream/:id", (req, res) => res.redirect(302, `${AU}/tracks/${encodeURIComponent(req.params.id)}/stream?${AUAPP}`));

// ---- stream audio YouTube Music (proxy, mendukung Range -> bisa seek & jalan di background) ----
app.get("/api/yt/stream/:id", async (req, res) => {
  if (!/^[A-Za-z0-9_-]{11}$/.test(req.params.id)) return res.sendStatus(400);
  try {
    const a = await getAudio(req.params.id);
    if (!a) return res.sendStatus(404);
    const ctl = new AbortController();
    res.on("close", () => ctl.abort());
    const up = await fetch(a.url, { headers: { "User-Agent": STREAM_UA, ...(req.headers.range ? { Range: req.headers.range } : {}) }, signal: ctl.signal });
    if (!up.ok && up.status !== 206) return res.sendStatus(up.status === 403 ? 502 : up.status);
    res.status(up.status);
    res.set("Content-Type", a.mimeType);
    for (const h of ["content-length", "content-range", "accept-ranges"]) if (up.headers.get(h)) res.set(h, up.headers.get(h));
    Readable.fromWeb(up.body).on("error", () => res.destroy()).pipe(res);
  } catch (e) { if (!res.headersSent) res.status(502).json({ error: e.message }); }
});

app.get("/api/search", async (req, res) => {
  if (req.query.s === "au") return res.json(await audiusSearch(req.query.q || ""));
  try { res.json((await yt.searchSongs(req.query.q || "")).map(song)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

const SECTIONS = [
  ["Lagi populer di Indonesia", "top hits indonesia 2026"],
  ["Hits global", "top global hits 2026"],
  ["Pop Indonesia terbaru", "pop indonesia terbaru"],
  ["Galau tapi enak", "lagu galau indonesia"],
  ["Santai & chill", "lagu santai chill"],
  ["K-Pop", "kpop hits"],
];
let homeCache = null, homeAt = 0;
app.get("/api/home", async (_, res) => {
  if (!homeCache || Date.now() - homeAt > 36e5) {
    const r = await Promise.all(SECTIONS.map(async ([title, q]) => {
      try { return { title, songs: (await yt.searchSongs(q)).filter(x => !x.duration || x.duration < 600).slice(0, 12).map(song) }; } catch { return null; }
    }));
    homeCache = r.filter(x => x && x.songs.length);
    homeAt = Date.now();
  }
  res.json(homeCache);
});

// ---- kategori pencarian ----
const CATS = [
  ["Pop","pop hits terbaru","#e8115b"],["Musik Indonesia","top hits indonesia","#d84000"],
  ["K-Pop","kpop hits","#8d67ab"],["Hip Hop","hip hop indonesia","#bc5900"],
  ["Rock","rock indonesia","#e91429"],["Dangdut","dangdut hits","#148a08"],
  ["Indie","indie indonesia","#0d73ec"],["Jazz","jazz santai","#7d4b32"],
  ["R&B","rnb hits","#dc148c"],["Elektronik","edm hits","#1e3264"],
  ["Chill","lagu chill","#477d95"],["Fokus","lofi fokus belajar","#503750"],
  ["Tidur","lagu pengantar tidur","#006450"],["Galau","lagu galau indonesia","#8c1932"],
  ["Santai","lagu santai","#af2896"],["Pesta","party hits","#7358ff"],
  ["Cinta","lagu cinta indonesia","#e1118c"],["Anime","anime songs","#2d46b9"],
  ["Lagu Jepang","jpop hits","#a06a00"],["Akustik","akustik indonesia","#ba5d07"],
  ["Metal","metal hits","#a91d0e"],["Klasik","musik klasik","#8d67ab"],
  ["Latin","latin hits","#1e3264"],["Kebugaran","workout music","#0b8a42"],
];
let catCache = null;
app.get("/api/browse", async (_, res) => {
  if (!catCache) {
    const out = [];
    for (let i = 0; i < CATS.length; i += 6)
      out.push(...await Promise.all(CATS.slice(i, i + 6).map(async ([name, q, color]) => {
        let cover = null;
        try { const x = (await yt.searchSongs(q))[0]; cover = x ? song(x).cover : null; } catch {}
        return { name, q, color, cover };
      })));
    catCache = out;
  }
  res.json(catCache);
});

// ---- video klip & lirik ----
const mvCache = new Map();
// ---- radio / autoplay: lagu serupa untuk menyambung antrean tanpa batas ----
app.get("/api/radio/:id", async (req, res) => {
  if (!/^[A-Za-z0-9_-]{11}$/.test(req.params.id)) return res.json([]);
  const ok = x => x.videoId && x.videoId !== req.params.id && (!x.duration || x.duration < 600);
  try {
    let list = (await yt.radio(req.params.id)).filter(ok);
    if (!list.length && req.query.q) list = (await yt.searchSongs(String(req.query.q))).filter(ok);
    res.json(list.map(song));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/mv", async (req, res) => {
  const q = req.query.q || "", d = +req.query.d || 0, k = q + "|" + d;
  if (!mvCache.has(k)) {
    let id = null;
    try {
      const v = await yt.searchVideos(q);
      const t = (req.query.t || "").toLowerCase(), a = (req.query.a || "").toLowerCase().split(",")[0].trim();
      const bad = /lyric|lirik|cover|live|remix|lofi|lo-fi|slowed|sped|karaoke|instrumental|reverb/i;
      id = v.find(x => Math.abs((x.duration || 0) - d) <= 30 && (x.artist?.name || "").toLowerCase().includes(a) && (bad.test(t) || !bad.test(x.name)))?.videoId || null;
    } catch {}
    mvCache.set(k, id);
  }
  res.json({ id: mvCache.get(k) });
});

const lyrCache = new Map();
app.get("/api/lyrics", async (req, res) => {
  const { id = "", title = "", artist = "" } = req.query, d = +req.query.d || 0;
  if (lyrCache.has(id)) return res.json(lyrCache.get(id));
  const out = { synced: null, plain: null };
  const clean = title.replace(/\s*[\(\[].*?[\)\]]/g, "").trim();
  const H = { headers: { "User-Agent": "termux-music/1.0" } };
  const find = async qs => {
    const u = new URL("https://lrclib.net/api/search");
    for (const [k, v] of Object.entries(qs)) u.searchParams.set(k, v);
    const r = await (await fetch(u, H)).json();
    return r.find(x => x.syncedLyrics && Math.abs((x.duration || 0) - d) <= 6) || r.find(x => x.syncedLyrics) || r[0];
  };
  try {
    const b = (await find({ track_name: clean, artist_name: artist })) || (await find({ q: clean + " " + artist }));
    if (b) { out.synced = b.syncedLyrics || null; out.plain = b.plainLyrics || null; }
  } catch {}
  lyrCache.set(id, out);
  res.json(out);
});

// ---- unduh lagu (dipakai fitur Unduhan / offline) ----
app.get("/api/dl/:id", async (req, res) => {
  const id = req.params.id, ctl = new AbortController();
  res.on("close", () => ctl.abort());
  try {
    if (id.startsWith("au_")) {
      const up = await fetch(`${AU}/tracks/${encodeURIComponent(id.slice(3))}/stream?${AUAPP}`, { redirect: "follow", signal: ctl.signal });
      if (!up.ok) return res.sendStatus(up.status);
      res.set("Content-Type", up.headers.get("content-type") || "audio/mpeg");
      if (up.headers.get("content-length")) res.set("Content-Length", up.headers.get("content-length"));
      return Readable.fromWeb(up.body).on("error", () => res.destroy()).pipe(res);
    }
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return res.sendStatus(400);
    const a = await getAudio(id);
    if (!a) return res.sendStatus(404);
    res.set("Content-Type", a.mimeType);
    const total = a.contentLength, H = { "User-Agent": STREAM_UA };
    if (!total) {
      const up = await fetch(a.url, { headers: H, signal: ctl.signal });
      if (!up.ok) return res.sendStatus(502);
      return Readable.fromWeb(up.body).on("error", () => res.destroy()).pipe(res);
    }
    res.set("Content-Length", String(total));
    const CH = 2 * 1024 * 1024;
    for (let s = 0; s < total && !ctl.signal.aborted; s += CH) {
      const up = await fetch(a.url, { headers: { ...H, Range: `bytes=${s}-${Math.min(s + CH, total) - 1}` }, signal: ctl.signal });
      if (!up.ok && up.status !== 206) throw new Error("sumber audio menolak (" + up.status + ")");
      for await (const c of Readable.fromWeb(up.body)) if (!res.write(c)) await once(res, "drain");
    }
    res.end();
  } catch (e) { if (!res.headersSent) res.status(502).json({ error: e.message }); else res.destroy(); }
});

// proxy gambar sampul (untuk mode offline) — hanya https & alamat publik
const privIp = ip => /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|::$|f[cd]|fe80|::ffff:(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i.test(ip);
app.get("/api/img", async (req, res) => {
  try {
    let u = new URL(String(req.query.u || ""));
    for (let hop = 0; hop < 4; hop++) {
      if (u.protocol !== "https:") return res.sendStatus(400);
      const ips = await dns.lookup(u.hostname, { all: true });
      if (!ips.length || ips.some(x => privIp(x.address))) return res.sendStatus(400);
      const r = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(8000) });
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { u = new URL(r.headers.get("location"), u); continue; }
      if (!r.ok || !(r.headers.get("content-type") || "").startsWith("image/")) return res.sendStatus(404);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 2e6) return res.sendStatus(413);
      res.set({ "Content-Type": r.headers.get("content-type"), "Cache-Control": "public, max-age=86400" });
      return res.end(buf);
    }
    res.sendStatus(400);
  } catch { res.sendStatus(400); }
});

// ---- dengar bareng: room sinkron lewat Server-Sent Events (butuh server yang jalan terus, mis. VPS) ----
const rooms = new Map();
const RALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => { let c; do { c = Array.from(crypto.randomBytes(5), b => RALPHA[b % RALPHA.length]).join(""); } while (rooms.has(c)); return c; };
const cleanSong = s => (s && typeof s.id === "string" && /^[\w-]{1,40}$/.test(s.id)) ? {
  id: s.id, title: String(s.title || "").slice(0, 200), artist: String(s.artist || "").slice(0, 200),
  cover: typeof s.cover === "string" ? s.cover.slice(0, 500) : undefined, duration: +s.duration || 0,
  src: s.src === "au" ? "au" : undefined, link: typeof s.link === "string" ? s.link.slice(0, 300) : undefined,
} : null;
const roomState = r => ({ queue: r.queue, qi: r.qi, playing: r.playing, pos: r.pos, at: r.at, rev: r.rev });
const roomMembers = r => [...r.members.values()].map(m => ({ id: m.id, name: m.name }));
const roomSend = (r, ev, data) => { const m = `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`; for (const x of r.members.values()) try { x.res.write(m); } catch {} };
const getRoom = req => rooms.get(String(req.params.code || "").toUpperCase());

const roomUser = req => db.tokens[String(req.headers.authorization || "").slice(7)] || null;
const needLogin = res => res.status(401).json({ error: "Daftar atau masuk dulu untuk Dengar Bareng" });
app.post("/api/room", (req, res) => {
  if (!roomUser(req)) return needLogin(res);
  const r = { code: newCode(), queue: [], qi: -1, playing: false, pos: 0, at: Date.now(), rev: 0, ver: 0, last: null, chat: [], cseq: 0, members: new Map(), idle: Date.now() };
  rooms.set(r.code, r);
  res.json({ code: r.code });
});
app.get("/api/room/:code", (req, res) => {
  const r = getRoom(req);
  if (!r) return res.status(404).json({ error: "Room tidak ditemukan" });
  res.json({ ok: 1, members: r.members.size, now: Date.now() });
});
app.get("/api/room/:code/events", (req, res) => {
  const r = getRoom(req);
  if (!r) return res.status(404).json({ error: "Room tidak ditemukan" });
  return res.status(410).json({ error: "Pakai /poll" });
  const id = String(req.query.cid || "").replace(/[^\w-]/g, "").slice(0, 40) || crypto.randomBytes(6).toString("hex");
  const name = String(req.query.name || "").trim().slice(0, 30) || "Tamu";
  req.socket.setTimeout(0); req.socket.setNoDelay(true);
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders?.();
  res.write("retry: 2000\n\n");
  const old = r.members.get(id);
  r.members.set(id, { id, name, res });
  if (old) try { old.res.end(); } catch {}
  res.write(`event: hello\ndata: ${JSON.stringify({ now: Date.now(), state: roomState(r), members: roomMembers(r) })}\n\n`);
  roomSend(r, "members", roomMembers(r));
  const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 15000);
  req.on("close", () => {
    clearInterval(ping);
    if (r.members.get(id)?.res === res) { r.members.delete(id); roomSend(r, "members", roomMembers(r)); }
    r.idle = Date.now();
  });
});
// polling biasa: dipakai aplikasi karena Cloudflare quick tunnel tidak mendukung SSE
app.get("/api/room/:code/poll", (req, res) => {
  const r = getRoom(req);
  if (!r) return res.status(404).json({ error: "Room tidak ditemukan" });
  const un = roomUser(req);
  if (!un) return needLogin(res);
  const id = String(req.query.cid || "").replace(/[^\w-]/g, "").slice(0, 40);
  if (!id) return res.status(400).json({ error: "cid wajib" });
  const name = String(un).slice(0, 30);
  const cur = r.members.get(id);
  if (cur) { cur.seen = Date.now(); cur.name = name; } else r.members.set(id, { id, name, seen: Date.now() });
  r.idle = Date.now();
  const out = { now: Date.now(), members: roomMembers(r), ver: r.ver, chat: r.chat.filter(m => m.id > (+req.query.c || 0)) };
  if (String(req.query.v) !== String(r.ver)) { out.state = roomState(r); if (r.last) { out.by = r.last.by; out.type = r.last.type; } }
  res.set("Cache-Control", "no-store").json(out);
});
app.post("/api/room/:code/leave", (req, res) => {
  const r = getRoom(req);
  if (r) { const id = String((req.body || {}).cid || ""); const m = r.members.get(id); if (m && !m.res) r.members.delete(id); }
  res.json({ ok: 1 });
});
app.post("/api/room/:code/chat", (req, res) => {
  const r = getRoom(req);
  if (!r) return res.status(404).json({ error: "Room tidak ditemukan" });
  const b = req.body || {}, m = r.members.get(String(b.cid || ""));
  if (!m) return res.status(403).json({ error: "Kamu belum gabung ke room ini" });
  const text = String(b.text || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!text) return res.status(400).json({ error: "Pesan kosong" });
  const now = Date.now();
  if (m.lc && now - m.lc < 400) return res.status(429).json({ error: "Pelan-pelan ya" });
  m.lc = now; m.seen = now;
  r.chat.push({ id: ++r.cseq, cid: m.id, name: m.name, text, t: now });
  if (r.chat.length > 100) r.chat.splice(0, r.chat.length - 100);
  res.json({ ok: 1 });
});
app.post("/api/room/:code/act", (req, res) => {
  const r = getRoom(req);
  if (!r) return res.status(404).json({ error: "Room tidak ditemukan" });
  const b = req.body || {}, m = r.members.get(String(b.cid || ""));
  if (!m) return res.status(403).json({ error: "Kamu belum gabung ke room ini" });
  const now = Date.now(), num = v => Math.max(0, +v || 0), skip = () => res.json({ ok: 1, skipped: 1 });
  switch (b.type) {
    case "set": {
      const q = (Array.isArray(b.queue) ? b.queue : []).map(cleanSong).filter(Boolean).slice(0, 300);
      if (!q.length) return res.status(400).json({ error: "Antrean kosong" });
      Object.assign(r, { queue: q, qi: Math.min(Math.max(b.qi | 0, 0), q.length - 1), pos: 0, playing: true, at: now, rev: r.rev + 1 });
      break;
    }
    case "goto": {
      const i = b.qi | 0;
      if ((b.from !== undefined && b.from !== r.qi) || i < 0 || i >= r.queue.length) return skip();
      Object.assign(r, { qi: i, pos: 0, playing: true, at: now, rev: r.rev + 1 });
      break;
    }
    case "pause": Object.assign(r, { pos: num(b.pos), playing: false, at: now }); break;
    case "resume": Object.assign(r, { pos: num(b.pos), playing: true, at: now }); break;
    case "seek": Object.assign(r, { pos: num(b.pos), at: now }); break;
    case "add": {
      const s = cleanSong(b.song);
      if (!s || r.queue.length >= 300) return skip();
      if (!r.queue.length) Object.assign(r, { queue: [s], qi: 0, pos: 0, playing: true, at: now, rev: r.rev + 1 });
      else if (b.next) r.queue.splice(r.qi + 1, 0, s); else r.queue.push(s);
      break;
    }
    case "rem": {
      const i = b.i | 0;
      if (i > r.qi && i < r.queue.length) r.queue.splice(i, 1); else return skip();
      break;
    }
    default: return res.status(400).json({ error: "Aksi tidak dikenal" });
  }
  m.seen = now; r.ver++; r.last = { by: m.name, type: b.type };
  roomSend(r, "state", { state: roomState(r), by: m.name, type: b.type });
  res.json({ ok: 1 });
});
setInterval(() => { const t = Date.now(); for (const r of rooms.values()) for (const [id, m] of r.members) if (!m.res && t - m.seen > 12000) r.members.delete(id); }, 3000).unref();
setInterval(() => { for (const [c, r] of rooms) if (!r.members.size && Date.now() - r.idle > 6e5) rooms.delete(c); }, 3e5).unref();

// ---- bagikan playlist lewat kode ----
db.shares ||= {};
const newPlCode = () => { let c; do { c = Array.from(crypto.randomBytes(6), b => RALPHA[b % RALPHA.length]).join(""); } while (db.shares[c]); return c; };
app.post("/api/pl", (req, res) => {
  const b = req.body || {};
  const songs = (Array.isArray(b.songs) ? b.songs : []).map(cleanSong).filter(Boolean).slice(0, 300);
  if (!songs.length) return res.status(400).json({ error: "Playlist masih kosong" });
  const keys = Object.keys(db.shares);
  if (keys.length >= 5000) delete db.shares[keys.sort((x, y) => db.shares[x].ts - db.shares[y].ts)[0]];
  const code = newPlCode();
  db.shares[code] = { name: String(b.name || "Playlist").trim().slice(0, 60) || "Playlist", songs, ts: Date.now() };
  save();
  res.json({ code });
});
app.get("/api/pl/:code", (req, res) => {
  const p = db.shares[String(req.params.code || "").toUpperCase()];
  if (!p) return res.status(404).json({ error: "Kode playlist tidak ditemukan" });
  res.json({ name: p.name, songs: p.songs });
});

// ---- akun ----
app.get("/api/config", (_, res) => res.json({ googleClientId: GCID }));
app.post("/api/auth/google", async (req, res) => {
  if (!GCID) return res.status(501).json({ error: "Login Google belum diaktifkan di server" });
  try {
    const r = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(req.body?.credential || ""));
    const g = await r.json();
    if (!r.ok || g.aud !== GCID || !["accounts.google.com", "https://accounts.google.com"].includes(g.iss))
      return res.status(401).json({ error: "Token Google tidak valid" });
    const un = "g_" + g.sub;
    const u = db.users[un] ||= { google: true, favorites: [], playlists: [], plays: {}, days: [], log: [] };
    u.email = g.email; u.gname = g.name || g.email; u.gphoto = g.picture || "";
    if (!u.nameEdited) u.name = u.gname;
    if (!u.photoEdited) u.photo = u.gphoto;
    res.json({ token: newToken(un), username: un, ...prof(u, un) });
  } catch { res.status(500).json({ error: "Gagal verifikasi Google" }); }
});

app.post("/api/auth/:mode", (req, res) => {
  const { username, password } = req.body || {};
  const u = (username || "").trim().toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(u) || (password || "").length < 4)
    return res.status(400).json({ error: "Username 3-20 karakter (huruf/angka/_), password min 4" });
  if (req.params.mode === "register") {
    if (db.users[u]) return res.status(409).json({ error: "Username sudah dipakai" });
    const salt = crypto.randomBytes(16).toString("hex");
    db.users[u] = { salt, hash: hash(password, salt), favorites: [], playlists: [] };
  } else {
    const x = db.users[u];
    if (!x || x.hash !== hash(password, x.salt)) return res.status(401).json({ error: "Username atau password salah" });
  }
  const token = crypto.randomBytes(24).toString("hex");
  db.tokens[token] = u;
  save();
  res.json({ token, username: u, ...prof(db.users[u], u) });
});

const auth = (req, res, next) => {
  const u = db.tokens[(req.headers.authorization || "").slice(7)];
  if (!u) return res.status(401).json({ error: "Belum login" });
  req.u = db.users[u]; req.un = u;
  next();
};
app.get("/api/library", auth, (req, res) => res.json({ favorites: req.u.favorites, playlists: req.u.playlists, plays: req.u.plays || {}, days: req.u.days || [], log: req.u.log || [] }));
app.put("/api/library", auth, (req, res) => {
  const { favorites = [], playlists = [], plays = {}, days = [], log = [] } = req.body;
  req.u.favorites = favorites; req.u.playlists = playlists; req.u.plays = plays; req.u.days = days.slice(-400); req.u.log = log.slice(-3000);
  save();
  res.json({ ok: 1 });
});

app.get("/api/profile", auth, (req, res) => res.json(prof(req.u, req.un)));
app.put("/api/profile", auth, (req, res) => {
  const { name, photo } = req.body || {}, u = req.u;
  if (typeof name === "string") {
    const n = name.trim().slice(0, 30);
    if (n) { u.name = n; u.nameEdited = true; } else { u.nameEdited = false; u.name = u.gname || req.un; }
  }
  if (typeof photo === "string") {
    if (photo === "") { u.photoEdited = false; u.photo = u.gphoto || ""; }
    else if (photo.startsWith("data:image/") && photo.length < 300000) { u.photo = photo; u.photoEdited = true; }
    else return res.status(400).json({ error: "Foto tidak valid" });
  }
  save();
  res.json(prof(u, req.un));
});

if (!VERCEL) app.listen(3000, "0.0.0.0", () => console.log("Jalan di http://localhost:3000"));
export default app;
