// Сертификати худимзо барои HTTPS-и маҳаллӣ (бе openssl ва бе интернет).
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Рамзгузории хурди ASN.1 DER
function tlv(tag, ...parts) {
  const body = Buffer.concat(parts);
  let len;
  if (body.length < 128) len = Buffer.from([body.length]);
  else {
    const hex = body.length.toString(16);
    const b = Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex');
    len = Buffer.concat([Buffer.from([0x80 | b.length]), b]);
  }
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
const seq = (...p) => tlv(0x30, ...p);
function oid(str) {
  const n = str.split('.').map(Number);
  const out = [n[0] * 40 + n[1]];
  for (let v of n.slice(2)) {
    const b = [v & 127];
    while ((v = Math.floor(v / 128))) b.unshift((v & 127) | 128);
    out.push(...b);
  }
  return tlv(0x06, Buffer.from(out));
}
const utc = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const ext = (id, value) => seq(oid(id), tlv(0x04, value));

function create(ips) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const alg = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const name = seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from('echat')))));
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const now = Date.now();
  const san = seq(
    tlv(0x82, Buffer.from('localhost')),
    ...['127.0.0.1', ...ips].map((ip) => tlv(0x87, Buffer.from(ip.split('.').map(Number)))),
  );
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    alg,
    name,
    seq(utc(new Date(now - 864e5)), utc(new Date(now + 800 * 864e5))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(
      ext('2.5.29.17', san),
      ext('2.5.29.37', seq(oid('1.3.6.1.5.5.7.3.1'))),
    )),
  );
  const der = seq(tbs, alg, tlv(0x03, Buffer.from([0]), crypto.sign('sha256', tbs, privateKey)));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    ips,
    expires: now + 790 * 864e5,
  };
}

// Сертификат нигоҳ дошта мешавад, то телефонҳо ҳар дафъа аз нав напурсанд
exports.getCertificate = function getCertificate(dir, ips) {
  const file = path.join(dir, 'cert.json');
  let old;
  try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* бори аввал */ }
  if (old && old.expires > Date.now() && ips.every((ip) => old.ips.includes(ip))) return { key: old.key, cert: old.cert };
  const c = create([...new Set([...ips, ...(old?.ips || [])])].slice(0, 20));
  fs.writeFileSync(file, JSON.stringify(c), { mode: 0o600 });
  return { key: c.key, cert: c.cert };
};
