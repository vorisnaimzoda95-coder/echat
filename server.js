// echat: чат дар як Wi‑Fi бе интернет, ё дар хостинг бо ECHAT_MODE=internet.
// Танҳо Node.js лозим аст, ягон пакети иловагӣ не.
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { pipeline } = require('stream');
const { Transform } = require('stream');
const { getCertificate } = require('./cert');
const net = require('./online');

const HTTP_PORT = Number(process.env.PORT) || 8080;
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 8443;
const MAX_FILE = net.ON ? net.LIMITS.file : 1024 * 1024 * 1024; // дар Wi‑Fi: 1 ГБ барои як файл
const TOO_BIG = `Файл аз ${net.ON ? net.LIMITS.file / 1048576 + ' МБ' : '1 ГБ'} калон аст`;
const HISTORY = 1000; // чанд паёми охирин ба корбар нишон дода мешавад

const FULL = 'Ҷойи шумо пур шуд. Файлҳои кӯҳнаи худро нест кунед.';
const PUBLIC = path.join(__dirname, 'public');
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILES = path.join(DATA, 'files');
const PHOTOS = path.join(DATA, 'photos');
const COLORS = 8; // шумораи рангҳо дар public/brand.js
const USERS_FILE = path.join(DATA, 'users.json');
const LOG_FILE = path.join(DATA, 'messages.jsonl');
fs.mkdirSync(FILES, { recursive: true });
fs.mkdirSync(PHOTOS, { recursive: true });

// ---------- Маълумот ----------
const users = new Map(); // id -> {id, name, key, bio, color, photo, contacts}
const byKey = new Map(); // калиди махфӣ (cookie) -> user
let messages = [];

try {
  for (const u of JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'))) {
    if (!Number.isInteger(u.color)) u.color = freeColor();
    users.set(u.id, u);
    if (net.ON) net.loadUser(u); else if (u.key) byKey.set(u.key, u);
  }
  for (const u of users.values()) for (const id of u.contacts || []) if (users.has(id)) net.link(u.id, id);
} catch (e) { if (e.code !== 'ENOENT') throw e; }

try {
  const seen = new Map();
  for (const line of fs.readFileSync(LOG_FILE, 'utf8').split('\n')) {
    if (!line) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; } // сатри нимкора баъди хомӯшшавии ногаҳонӣ
    if (m.deleted) seen.delete(m.deleted); else seen.set(m.id, m);
  }
  messages = [...seen.values()];
} catch (e) { if (e.code !== 'ENOENT') throw e; }

// Ҷойи банди диск: ҳамагӣ ва барои ҳар корбар
let diskUsed = 0;
const usedBy = new Map();
function addDisk(id, n) { diskUsed += n; usedBy.set(id, (usedBy.get(id) || 0) + n); }
for (const m of messages) {
  if (m.size) addDisk(m.from, m.size);
  if (m.to !== 'all') net.link(m.from, m.to);
}

// Рангеро медиҳад, ки камтар истифода шудааст
function freeColor() {
  const n = new Array(COLORS).fill(0);
  for (const u of users.values()) n[u.color]++;
  return n.indexOf(Math.min(...n));
}
function saveUsers() {
  fs.writeFileSync(USERS_FILE + '.tmp', JSON.stringify([...users.values()]));
  fs.renameSync(USERS_FILE + '.tmp', USERS_FILE);
}
const appendLog = (o) => fs.appendFileSync(LOG_FILE, JSON.stringify(o) + '\n');
const newId = () => crypto.randomBytes(12).toString('hex');

// ---------- Пайвастҳои зинда (Server-Sent Events) ----------
const conns = new Map(); // userId -> Set(res)
const isOnline = (id) => (conns.get(id)?.size || 0) > 0;
const publicUser = (u) => ({ id: u.id, name: u.name, bio: u.bio || '', color: u.color, photo: u.photo || null, online: isOnline(u.id) });

function emit(userId, event, data) {
  for (const res of conns.get(userId) || []) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function broadcast(event, data) { for (const id of conns.keys()) emit(id, event, data); }

const blocks = (a, b) => !!users.get(a)?.blocked?.includes(b); // a одами b-ро манъ кардааст
// Профили u ҳамон тавре, ки viewer мебинад: касе, ки шуморо манъ кард, «ғоиб» менамояд
const viewFor = (viewer, u) => ({ ...publicUser(u), online: isOnline(u.id) && !(net.ON && blocks(u.id, viewer)) });
// Дар Wi‑Fi ҳама ҳамаро мебинанд, дар интернет танҳо шиносҳо
function announce(u) {
  if (!net.ON) return broadcast('user', publicUser(u));
  emit(u.id, 'user', publicUser(u));
  for (const id of net.circle(u.id)) if (conns.has(id)) emit(id, 'user', viewFor(id, u));
}
function introduce(a, b) {
  if (!net.link(a, b) || !net.ON) return;
  emit(a, 'user', viewFor(a, users.get(b)));
  emit(b, 'user', viewFor(b, users.get(a)));
}
const canSee = (m, id) => m.to === 'all' || m.to === id || m.from === id;

function deliver(event, m, data) {
  if (m.to === 'all') return broadcast(event, data);
  emit(m.from, event, data);
  if (m.to !== m.from) emit(m.to, event, data);
}
function addMessage(m) {
  if (m.to !== 'all') introduce(m.from, m.to);
  messages.push(m);
  appendLog(m);
  deliver('message', m, m);
}
setInterval(() => { for (const set of conns.values()) for (const r of set) r.write(': ping\n\n'); }, 20000).unref();

// ---------- Ёрирасонҳо ----------
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Маълумот аз ҳад калон аст')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const raw = await readBody(req, 256 * 1024);
  try {
    const v = JSON.parse(raw.toString('utf8'));
    if (v && typeof v === 'object') return v;
  } catch { /* поён */ }
  throw new HttpError(400, 'Дархост нодуруст аст');
}
// Навъи сурат аз рӯи байтҳои аввал, на аз рӯи гуфтаи браузер
function imageType(b) {
  if (b.length > 12) {
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.readUInt32BE(0) === 0x89504e47) return 'image/png';
    if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  }
  return null;
}
function json(res, code, data, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}
function auth(req) {
  // Браузер метавонад cookie-и кӯҳнаро ҳам фиристад, пас ҳамаашро месанҷем
  for (const token of tokensOf(req)) {
    const u = net.ON ? net.userOf(token) : byKey.get(token);
    if (u) return u;
  }
  return undefined;
}
const tokensOf = (req) => [...(req.headers.cookie || '').matchAll(/(?:^|;\s*)(?:echat|hamsoya)=([a-f0-9]{48})/g)].map((m) => m[1]);
function limit(key, max, seconds, msg = 'Хеле зуд. Каме сабр кунед ва аз нав кӯшиш кунед.') {
  if (net.ON && !net.allow(key, max, seconds)) throw new HttpError(429, msg);
}
// Аломатҳои ноаёнро мегирем, то касе номи каси дигарро тақлид накунад
const cleanName = (s) => String(s || '').normalize('NFKC').replace(/[\p{C}\u115f\u1160\u3164]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 30);
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
function setProfile(user, b) {
  if (typeof b.bio === 'string') user.bio = b.bio.replace(/\s+/g, ' ').trim().slice(0, 140);
  if (Number.isInteger(b.color) && b.color >= 0 && b.color < COLORS) user.color = b.color;
  else if (user.color === undefined) user.color = freeColor();
}
function checkTarget(to, me) {
  if (net.ON && to === 'all') throw new HttpError(400, 'Чати умумӣ дар ин ҷо нест');
  if (to !== 'all' && !users.has(to)) throw new HttpError(400, 'Чунин корбар нест');
  if (net.ON && blocks(me.id, to)) throw new HttpError(403, 'Шумо ин одамро манъ кардаед');
  if (net.ON && blocks(to, me.id)) throw new HttpError(403, 'Ба ин одам навишта наметавонед');
  return to;
}
const isLocal = (req) => /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '');

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      const wifi = /wi-?fi|wlan|wireless|беспровод/i.test(name) || a.address.startsWith('192.168.137.');
      out.push({ name, address: a.address, wifi });
    }
  }
  return out.sort((a, b) => b.wifi - a.wifi);
}

// ---------- API ----------
const SAFE_INLINE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/[\w.+-]+|audio\/[\w.+-]+)$/;

// Дар ҷустуҷӯ ҳолати «дар шабака» танҳо барои шиносҳо намоён аст
const stranger = (me, u) => ({ ...viewFor(me.id, u), online: net.circle(me.id).has(u.id) && viewFor(me.id, u).online });

async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  if (route === 'GET /api/info') {
    if (net.ON) return json(res, 200, { internet: true });
    return json(res, 200, { addresses: lanAddresses(), port: HTTP_PORT, httpsPort: HTTPS_PORT });
  }
  if (net.ON && req.method === 'POST' && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
    throw new HttpError(403, 'Дархост аз сайти дигар');
  }
  if (net.ON && (route === 'POST /api/signup' || route === 'POST /api/login')) {
    const b = await readJson(req);
    const name = cleanName(b.name), password = typeof b.password === 'string' ? b.password.normalize('NFKC') : '', ip = net.ipOf(req);
    if (!name) throw new HttpError(400, 'Номи худро нависед');
    if (password.length > 200) throw new HttpError(400, 'Парол аз ҳад дароз аст');
    const find = () => [...users.values()].find((u) => sameName(u.name, name));
    let user;
    if (route === 'POST /api/signup') {
      if (password.length < 8) throw new HttpError(400, 'Парол бояд ақаллан 8 аломат бошад');
      if (sameName(password, name)) throw new HttpError(400, 'Парол набояд ҳамон ном бошад');
      if (find()) throw new HttpError(409, 'Ин ном банд аст. Номи дигар нависед');
      limit('signup:' + ip, 30, 3600, 'Аз ин шабака профилҳои зиёд сохта шуданд. Баъди як соат кӯшиш кунед.');
      const pass = await net.hashPassword(password);
      if (find()) throw new HttpError(409, 'Ин ном банд аст. Номи дигар нависед');
      user = { id: newId(), name, pass };
      setProfile(user, b);
      users.set(user.id, user);
    } else {
      const wait = 'Кӯшишҳои зиёд. Баъди 15 дақиқа аз нав кӯшиш кунед.';
      limit('login:' + ip, 200, 900, wait);
      limit('login:' + ip + ':' + name.toLowerCase(), 10, 900, wait);
      user = find();
      if (!(await net.checkPassword(password, user?.pass))) throw new HttpError(403, 'Ном ё парол нодуруст аст');
    }
    const cookie = net.openSession(user);
    saveUsers();
    return json(res, 200, publicUser(user), { 'Set-Cookie': cookie });
  }
  if (route === 'POST /api/join') {
    const b = await readJson(req);
    const name = cleanName(b.name);
    if (!name) throw new HttpError(400, 'Номи худро нависед');
    const me = auth(req);
    if (net.ON && !me) throw new HttpError(401, 'Аввал дароед');
    if (me) limit('profile:' + me.id, 30, 3600);
    const clash = [...users.values()].some((u) => u !== me && (net.ON || isOnline(u.id)) && sameName(u.name, name));
    if (clash) throw new HttpError(409, 'Ин ном ҳоло банд аст. Номи дигар нависед');
    const user = me || { id: newId(), key: crypto.randomBytes(24).toString('hex') };
    user.name = name;
    setProfile(user, b);
    users.set(user.id, user);
    if (!net.ON) byKey.set(user.key, user);
    saveUsers();
    announce(user);
    return json(res, 200, publicUser(user), net.ON ? {} : {
      'Set-Cookie': `echat=${user.key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`,
    });
  }

  const me = auth(req);
  if (!me) throw new HttpError(401, 'Аввал дароед');

  if (route === 'GET /api/me') return json(res, 200, publicUser(me));

  if (net.ON) {
    if (route === 'POST /api/logout') {
      for (const t of tokensOf(req)) if (net.userOf(t) === me) {
        net.closeSession(me, t);
        for (const r of conns.get(me.id) || []) if (r.tokens?.includes(t)) r.end(); // равзанаҳои дигари ҳамин браузер
      }
      saveUsers();
      return json(res, 200, {}, { 'Set-Cookie': 'echat=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
    }
    if (route === 'POST /api/search') {
      limit('search:' + me.id, 60, 60);
      const q = cleanName((await readJson(req)).q).toLowerCase();
      if (q.length < 2) return json(res, 200, { users: [] });
      const found = [...users.values()].filter((u) => u !== me && !blocks(u.id, me.id) && u.name.toLowerCase().includes(q));
      const rank = (u) => (u.name.toLowerCase() === q ? 0 : u.name.toLowerCase().startsWith(q) ? 1 : 2);
      found.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
      return json(res, 200, { users: found.slice(0, 20).map((u) => stranger(me, u)) });
    }
    if (route === 'POST /api/user') {
      limit('search:' + me.id, 60, 60);
      const u = users.get((await readJson(req)).id);
      if (!u || blocks(u.id, me.id)) throw new HttpError(404, 'Соҳиби ин силка ёфт нашуд');
      return json(res, 200, stranger(me, u));
    }
    if (route === 'POST /api/block') {
      const { id, block } = await readJson(req);
      if (!users.has(id) || id === me.id) throw new HttpError(404, 'Чунин одам нест');
      me.blocked = (me.blocked || []).filter((x) => x !== id);
      if (block) {
        me.blocked.push(id);
        me.contacts = (me.contacts || []).filter((x) => x !== id);
      }
      saveUsers();
      emit(me.id, 'contacts', me.contacts || []);
      emit(me.id, 'blocked', me.blocked);
      if (net.circle(me.id).has(id)) emit(id, 'user', viewFor(id, me));
      return json(res, 200, { blocked: me.blocked });
    }
  }

  // Сурати профил: ҳар сурати нав id-и нав мегирад, то телефонҳо сурати кӯҳнаро нишон надиҳанд
  if (route === 'POST /api/photo' || route === 'POST /api/photo/remove') {
    let photo = null;
    limit('photo:' + me.id, 20, 3600);
    if (route === 'POST /api/photo') {
      const buf = await readBody(req, 5 * 1024 * 1024);
      if (!imageType(buf)) throw new HttpError(415, 'Танҳо сурати JPG, PNG ё WebP мешавад');
      photo = newId();
      await fs.promises.writeFile(path.join(PHOTOS, photo), buf);
    }
    const old = me.photo;
    me.photo = photo;
    saveUsers();
    if (old) fs.rm(path.join(PHOTOS, old), { force: true }, () => {});
    announce(me);
    return json(res, 200, publicUser(me));
  }

  if (route === 'GET /api/events') {
    if (net.ON && (conns.get(me.id)?.size || 0) >= 12) throw new HttpError(429, 'Равзанаҳои зиёд кушодаанд');
    res.tokens = tokensOf(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const first = !isOnline(me.id);
    if (!conns.has(me.id)) conns.set(me.id, new Set());
    conns.get(me.id).add(res);
    const people = net.ON ? [publicUser(me), ...[...net.circle(me.id)].map((id) => viewFor(me.id, users.get(id)))] : [...users.values()].map(publicUser);
    const mine = messages.filter((m) => canSee(m, me.id)).slice(-HISTORY);
    res.write(`retry: 2000\nevent: init\ndata: ${JSON.stringify({ me: publicUser(me), contacts: me.contacts || [], blocked: me.blocked || [], ice: net.ON ? net.iceServers() : [], maxFile: MAX_FILE, users: people, messages: mine })}\n\n`);
    if (first) announce(me);
    req.on('close', () => {
      conns.get(me.id)?.delete(res);
      setTimeout(() => { if (!isOnline(me.id)) announce(me); }, 2500);
    });
    return;
  }

  if (route === 'POST /api/message') {
    limit('msg:' + me.id, 40, 20);
    const b = await readJson(req);
    const text = String(b.text || '').trim().slice(0, 10000);
    if (!text) throw new HttpError(400, 'Паём холӣ аст');
    const m = { id: newId(), from: me.id, to: checkTarget(b.to, me), kind: 'text', text, at: Date.now() };
    addMessage(m);
    return json(res, 200, m);
  }

  if (route === 'POST /api/upload') {
    let meta;
    try { meta = JSON.parse(decodeURIComponent(req.headers['x-meta'])); } catch { throw new HttpError(400, 'Дархост нодуруст аст'); }
    const to = checkTarget(meta.to, me);
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    let kind = ['image', 'video', 'voice'].includes(meta.kind) ? meta.kind : 'file';
    if (!SAFE_INLINE.test(mime)) kind = 'file';
    // Ҳаҷмро пешакӣ месанҷем, то корбар сабаби радро бинад, на пайвасти кандашударо
    const planned = Number(req.headers['content-length']) || 0;
    if (planned > MAX_FILE) throw new HttpError(413, TOO_BIG);
    if (net.ON && (usedBy.get(me.id) || 0) + planned > net.LIMITS.user) throw new HttpError(413, FULL);
    if (net.ON && diskUsed + planned > net.LIMITS.total) throw new HttpError(507, 'Дар сервер ҷой намондааст');
    limit('upload:' + me.id, 40, 600);
    const id = newId();
    const file = path.join(FILES, id);
    let size = 0;
    const meter = new Transform({
      transform(chunk, _, cb) {
        size += chunk.length;
        addDisk(me.id, chunk.length);
        if (size > MAX_FILE) return cb(new HttpError(413, TOO_BIG));
        if (net.ON && usedBy.get(me.id) > net.LIMITS.user) return cb(new HttpError(413, FULL));
        if (net.ON && diskUsed > net.LIMITS.total) return cb(new HttpError(507, 'Дар сервер ҷой намондааст'));
        cb(null, chunk);
      },
    });
    await new Promise((resolve, reject) =>
      pipeline(req, meter, fs.createWriteStream(file), (err) => {
        if (!err) return resolve();
        addDisk(me.id, -size);
        fs.rm(file, { force: true }, () => reject(err));
      }));
    const m = { id, from: me.id, to, kind, at: Date.now(), mime, size, name: String(meta.name || 'файл').slice(0, 200) };
    if (kind === 'voice') {
      m.duration = Math.min(Math.max(Number(meta.duration) || 0, 0), 36000);
      m.peaks = Array.isArray(meta.peaks) ? meta.peaks.slice(0, 64).map((n) => Math.min(Math.max(Number(n) || 0, 0), 100)) : [];
    }
    addMessage(m);
    return json(res, 200, m);
  }

  if (route === 'POST /api/delete') {
    const { id } = await readJson(req);
    const i = messages.findIndex((m) => m.id === id && m.from === me.id);
    if (i < 0) throw new HttpError(404, 'Паём ёфт нашуд');
    const [m] = messages.splice(i, 1);
    appendLog({ deleted: m.id });
    if (m.size) addDisk(m.from, -m.size);
    if (m.kind !== 'text') fs.rm(path.join(FILES, m.id), { force: true }, () => {});
    deliver('delete', m, { id: m.id });
    return json(res, 200, {});
  }

  // Рӯйхати одамони ман. Он танҳо ба худам намоён аст
  if (route === 'POST /api/contacts') {
    const { id, add } = await readJson(req);
    limit('contacts:' + me.id, 60, 600);
    if (!users.has(id) || (net.ON && add && blocks(id, me.id))) throw new HttpError(404, 'Чунин одам дар echat нест');
    if (net.ON && add && blocks(me.id, id)) throw new HttpError(403, 'Аввал ӯро аз манъ бароред');
    if (id === me.id) throw new HttpError(400, 'Ин худи шумо ҳастед');
    const had = (me.contacts || []).includes(id);
    me.contacts = (me.contacts || []).filter((x) => x !== id);
    if (add && me.contacts.length >= 1000) throw new HttpError(400, 'Рӯйхат пур аст');
    if (add) { me.contacts.push(id); introduce(me.id, id); }
    saveUsers();
    emit(me.id, 'contacts', me.contacts);
    if (add && !had) emit(id, 'added', { from: me.id });
    return json(res, 200, { contacts: me.contacts });
  }

  if (route === 'POST /api/typing') {
    limit('typing:' + me.id, 60, 60);
    const to = checkTarget((await readJson(req)).to, me);
    const data = { from: me.id, to };
    if (to === 'all') broadcast('typing', data); else emit(to, 'typing', data);
    return json(res, 200, {});
  }

  // Сигналҳои занг (WebRTC). Худи овоз ва видео мустақим байни ду дастгоҳ мераванд.
  if (route === 'POST /api/signal') {
    const { to, data } = await readJson(req);
    if (!users.has(to) || !data || typeof data !== 'object') throw new HttpError(400, 'Дархост нодуруст аст');
    limit('signal:' + me.id, 400, 60);
    if (net.ON) {
      checkTarget(to, me);
      // Ношинос занг зада наметавонад: қабулкунанда бояд шуморо илова карда ё ба шумо навишта бошад
      const welcome = users.get(to).contacts?.includes(me.id) || messages.some((m) => m.from === to && m.to === me.id);
      const reply = users.get(me.id).contacts?.includes(to) || messages.some((m) => m.from === me.id && m.to === to);
      if (data.type === 'ring' ? !welcome : !welcome && !reply) throw new HttpError(403, 'Аввал ӯ бояд шуморо илова кунад ё ба шумо ҷавоб нависад');
    }
    if (!isOnline(to)) throw new HttpError(409, 'Ин одам ҳоло дар шабака нест');
    emit(to, 'signal', { from: me.id, data });
    if (data.type === 'accept' || data.type === 'decline') {
      emit(me.id, 'signal', { from: me.id, data: { type: 'handled', callId: data.callId } });
    }
    return json(res, 200, {});
  }
  throw new HttpError(404, 'Ёфт нашуд');
}

// ---------- Файлҳои фиристодашуда (бо Range, вагарна Safari видеоро намекушояд) ----------
function serveUpload(req, res, url) {
  const me = auth(req);
  const m = messages.find((x) => x.id === url.pathname.slice(7) && x.kind !== 'text');
  if (!me || !m || !canSee(m, me.id)) throw new HttpError(404, 'Ёфт нашуд');
  const file = path.join(FILES, m.id);
  let size;
  try { size = fs.statSync(file).size; } catch { throw new HttpError(404, 'Ёфт нашуд'); }
  const inline = m.kind !== 'file' && !url.searchParams.has('download');
  const headers = {
    'Content-Type': SAFE_INLINE.test(m.mime) ? m.mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(m.name).replace(/['()*]/g, escape)}`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=31536000, immutable',
  };
  let start = 0;
  let end = size - 1;
  let code = 200;
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (r && (r[1] || r[2])) {
    if (r[1]) { start = Number(r[1]); if (r[2]) end = Math.min(Number(r[2]), end); }
    else start = Math.max(size - Number(r[2]), 0);
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    code = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = size ? end - start + 1 : 0;
  res.writeHead(code, headers);
  if (req.method === 'HEAD' || !size) return res.end();
  pipeline(fs.createReadStream(file, { start, end }), res, () => {});
}

async function servePhoto(req, res, url) {
  const id = url.pathname.slice(8);
  if (!auth(req) || ![...users.values()].some((u) => u.photo === id)) throw new HttpError(404, 'Ёфт нашуд');
  const buf = await fs.promises.readFile(path.join(PHOTOS, id)).catch(() => { throw new HttpError(404, 'Ёфт нашуд'); });
  res.writeHead(200, { 'Content-Type': imageType(buf), 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=31536000, immutable' });
  res.end(buf);
}

// ---------- Саҳифаҳо ----------
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const STATIC = new Set(['index.html', 'welcome.html', 'style.css', 'app.js', 'cloud.js', 'stories.js', 'photo.js', 'brand.js', 'qr.js', 'welcome.js', 'icon.svg', 'logo.svg']);

// Файл худаш барои GitHub Pages аст (data-cloud). Ин сервер онро ба реҷаи худ мегузаронад
const INDEX = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8').replace(' data-cloud', net.ON ? ' data-net' : '');

function serveStatic(req, res, name) {
  if (!STATIC.has(name)) throw new HttpError(404, 'Ёфт нашуд');
  res.writeHead(200, { 'Content-Type': `${TYPES[path.extname(name)]}; charset=utf-8`, 'Cache-Control': 'no-cache' });
  if (name === 'index.html') return res.end(INDEX);
  pipeline(fs.createReadStream(path.join(PUBLIC, name)), res, () => {});
}

async function handle(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'");
  if (net.ON) {
    if (req.headers['x-forwarded-proto'] === 'http') {
      res.writeHead(308, { Location: `https://${req.headers.host}${req.url}` });
      return res.end();
    }
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Иҷозат нест');
    if (url.pathname.startsWith('/files/')) return serveUpload(req, res, url);
    if (url.pathname.startsWith('/photos/')) return await servePhoto(req, res, url);
    if (url.pathname === '/') {
      // Аз телефон бо http: саҳифаи тавзеҳ, ки ба https мебарад (барои микрофон ва камера)
      const secure = net.ON || req.socket.encrypted || isLocal(req);
      return serveStatic(req, res, secure ? 'index.html' : 'welcome.html');
    }
    serveStatic(req, res, url.pathname.slice(1));
  } catch (e) {
    const code = e.code >= 400 && e.code < 600 ? e.code : 500;
    if (code === 500 && !req.destroyed) console.error(e);
    if (!res.headersSent && !res.destroyed) json(res, code, { error: code === 500 ? 'Хатои сервер' : e.message });
  }
}

const opts = { requestTimeout: net.ON ? 15 * 60000 : 0 }; // видеои калон метавонад дер бор шавад
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
const onError = (port) => (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Порти ${port} банд аст. Шояд echat аллакай кор мекунад.` : e);
  process.exit(1);
};
const plain = http.createServer(opts, handle).on('error', onError(HTTP_PORT));

if (net.ON) {
  plain.listen(HTTP_PORT, '0.0.0.0', () => console.log(`echat дар реҷаи интернет, порти ${HTTP_PORT}, маълумот дар ${DATA}`));
} else {
  const secure = https.createServer({ ...opts, ...getCertificate(DATA, lanAddresses().map((a) => a.address)) }, handle).on('error', onError(HTTPS_PORT));
  plain.listen(HTTP_PORT, '0.0.0.0', () => {
    secure.listen(HTTPS_PORT, '0.0.0.0', () => {
      console.log('\n  echat кор мекунад.\n');
      console.log(`  Дар ҳамин компютер:  http://localhost:${HTTP_PORT}`);
      for (const a of lanAddresses()) console.log(`  Барои телефонҳо:     http://${a.address}:${HTTP_PORT}   (${a.name})`);
      console.log('\n  Ин тирезаро напӯшед. Барои қатъ кардан: Ctrl+C\n');
    });
  });
}
