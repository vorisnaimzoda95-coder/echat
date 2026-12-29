// Реҷаи интернет: парол, сеансҳо, маҳдудиятҳо ва кӣ киро мебинад.
// Дар реҷаи Wi‑Fi (start.bat) ин файл истифода намешавад.
'use strict';
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

// Дар Render ва Railway худаш фаъол мешавад, то чат тасодуфан бе парол дар интернет намонад
const ON = process.env.ECHAT_MODE ? process.env.ECHAT_MODE === 'internet' : !!(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT_NAME);
const MB = 1024 * 1024;
const LIMITS = {
  file: (Number(process.env.MAX_FILE_MB) || 50) * MB,
  user: (Number(process.env.MAX_USER_MB) || 300) * MB,
  total: (Number(process.env.MAX_TOTAL_MB) || 4000) * MB,
};

// ---------- Парол ----------
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * MB };
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 32, COST);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}
const DUMMY = hashPassword('echat-dummy'); // то ҷавоб барои номи нодуруст низ ҳамон қадар вақт гирад
async function checkPassword(password, stored) {
  const [salt, hash] = (stored || (await DUMMY)).split(':');
  const got = await scrypt(password, Buffer.from(salt, 'hex'), 32, COST);
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex')) && !!stored;
}

// ---------- Сеансҳо: дар диск танҳо хеши токен меистад ----------
const sessions = new Map(); // хеш -> user
const digest = (token) => crypto.createHash('sha256').update(token).digest('hex');
function loadUser(u) { for (const h of u.sessions || []) sessions.set(h, u); }
function openSession(u) {
  const token = crypto.randomBytes(24).toString('hex');
  u.sessions = [...(u.sessions || []), digest(token)];
  while (u.sessions.length > 10) sessions.delete(u.sessions.shift());
  sessions.set(u.sessions.at(-1), u);
  return `echat=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=31536000`;
}
function closeSession(u, token) {
  const h = digest(token);
  sessions.delete(h);
  u.sessions = (u.sessions || []).filter((x) => x !== h);
}
const userOf = (token) => sessions.get(digest(token));

// ---------- Маҳдудияти суръат ----------
const hits = new Map();
function allow(key, max, seconds) {
  const now = Date.now();
  let h = hits.get(key);
  if (!h || h.until < now) hits.set(key, (h = { n: 0, until: now + seconds * 1000 }));
  return ++h.n <= max;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.until < now) hits.delete(k); }, 60000).unref();
// Прокси-и хостинг суроғаи ҳақиқиро ба охир илова мекунад; қисми аввалро корбар сохта карда метавонад
const ipOf = (req) => String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() || req.socket.remoteAddress || '';

// ---------- Кӣ киро мешиносад: танҳо онҳо профил ва ҳолати якдигарро мегиранд ----------
const known = new Map(); // id -> Set(id)
function link(a, b) {
  if (a === b) return false;
  if (!known.has(a)) known.set(a, new Set());
  if (!known.has(b)) known.set(b, new Set());
  const fresh = !known.get(a).has(b);
  known.get(a).add(b);
  known.get(b).add(a);
  return fresh;
}
const circle = (id) => known.get(id) || new Set();

// Барои занг: STUN ройгон аст, TURN-ро соҳиби сервер дар танзимот медиҳад
function iceServers() {
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  if (process.env.TURN_URL) {
    list.push({ urls: process.env.TURN_URL.split(',').map((s) => s.trim()), username: process.env.TURN_USER || '', credential: process.env.TURN_PASS || '' });
  }
  return list;
}

module.exports = { ON, LIMITS, hashPassword, checkPassword, loadUser, openSession, closeSession, userOf, allow, ipOf, link, circle, iceServers };
