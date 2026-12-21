import express from "express";
import cors from "cors";
import { Readable } from "node:stream";
import { yt, getAudio, STREAM_UA } from "./ytsrc.mjs";
import crypto from "crypto";
import fs from "fs";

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
