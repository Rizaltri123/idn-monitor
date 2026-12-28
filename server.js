// IDN Network Monitor - tanpa dependensi, cukup: node server.js (Node 22.13+)
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { execFile } = require('child_process');
const seed = require('./seed');
const openStore = require('./store');
const openVault = require('./vault');
const openAuth = require('./auth');
const xlsx = require('./xlsx');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
const PORT = Number(process.env.PORT) || 4100;
const HOST = process.env.HOST || '127.0.0.1'; // selain komputer ini sendiri: wajib HTTPS dan login
const TLS = process.env.TLS_CERT && process.env.TLS_KEY ? { cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY), minVersion: 'TLSv1.2' } : null;
const LOCAL = HOST === '127.0.0.1' || HOST === 'localhost';
const PROXY = process.env.PROXY === '1'; // di belakang Nginx (aaPanel): HTTPS diurus Nginx, login wajib
if (PROXY && !LOCAL) { console.error('PROXY=1 harus memakai HOST=127.0.0.1.'); process.exit(1); }
if (!LOCAL && !TLS) { console.error('HOST terbuka ke jaringan butuh TLS_CERT dan TLS_KEY (HTTPS).'); process.exit(1); }
const INTERVALS = [0, 5, 30, 60, 300]; // detik; 0 = ping dimatikan
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'network.db');
const PUBLIC = path.join(__dirname, 'public');
const HISTORY = 60;

/* ---------- data ---------- */
// Pertama kali jalan: pindahkan data dari network.json versi lama bila ada. File lama tidak dihapus.
const OLD = path.join(path.dirname(DATA_FILE), 'network.json');
const store = openStore(DATA_FILE, () => fs.existsSync(OLD) ? JSON.parse(fs.readFileSync(OLD, 'utf8')) : seed());
let db = store.load();
const vault = openVault(store.sql);
const auth = openAuth(store.sql);
const needLogin = () => PROXY || !LOCAL || auth.any();
let interval = store.getInterval() ?? 5;

/* ---------- validasi ---------- */
class Bad extends Error {}
const text = (v, max = 120) => String(v ?? '').trim().slice(0, max);
function host(v) {
  const s = text(v, 253);
  if (!s) return '';
  if (/^[\d.]+$/.test(s) && !net.isIPv4(s)) throw new Bad(`IP "${s}" tidak valid`);
  if (!/^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(s)) throw new Bad(`IP/hostname "${s}" tidak valid`);
  return s;
}
function vlanId(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 4094) throw new Bad('VLAN harus angka 1-4094');
  return n;
}
function ipv4(v) {
  const s = text(v, 60);
  if (s && !net.isIPv4(s)) throw new Bad(`IP "${s}" tidak valid. Contoh: 192.168.70.25`);
  return s;
}
const ipNum = s => s.split('.').reduce((a, x) => a * 256 + Number(x), 0);
function subnet(v, old) {
  const s = text(v, 60).replace(/\s+/g, '');
  if (!s || s === old) return s;
  const [ip, bits] = s.split('/');
  if (!net.isIPv4(ip) || !/^\d+$/.test(bits || '') || bits < 16 || bits > 30) throw new Bad(`Subnet "${s}" tidak valid. Contoh: 192.168.70.0/24 (dari /16 sampai /30)`);
  return s;
}
// Semua pemakai sebuah IP, untuk mencegah satu IP dicatat ke dua perangkat.
function ipOwners(ip) {
  const out = [], n = ipNum(ip);
  db.switches.forEach(s => {
    if (s.ip === ip) out.push({ name: swName(s) });
    Object.entries(s.ports).forEach(([k, p]) => { if (p.ip === ip) out.push({ name: p.device || serverName(p.serverId), at: `${swName(s)} port ${k}`, port: `${s.id}:${k}`, serverId: p.serverId }); });
  });
  db.servers.forEach(s => [s, ...s.vms].forEach(x => { if (x.ip === ip) out.push({ name: x.name, serverId: s.id }); }));
  db.reserved.forEach(r => { if (ipNum(r.from) <= n && n <= ipNum(r.to)) out.push({ name: r.name, reserved: r.id }); });
  return out;
}
function assertFree(ip, mine) {
  const o = ipOwners(ip).find(x => !mine(x));
  if (o) throw new Bad(`IP ${ip} sudah dipakai ${[o.name, o.at && `(${o.at})`].filter(Boolean).join(' ')}`);
}
const sameName = (a, b) => !!a && a.toLowerCase() === String(b).toLowerCase();
// Hanya IP yang baru diisi yang diperiksa, supaya data lama yang terlanjur dobel tetap bisa diedit.
function assertServerIps(s, old) {
  const before = old ? [old, ...old.vms].map(x => x.ip) : [], seen = new Set();
  for (const x of [s, ...s.vms]) {
    if (!net.isIPv4(x.ip) || x.ip.startsWith('127.')) continue;
    if (seen.has(x.ip) && before.filter(ip => ip === x.ip).length < 2) throw new Bad(`IP ${x.ip} dipakai dua kali di ${s.name}`);
    seen.add(x.ip);
    if (!before.includes(x.ip)) assertFree(x.ip, o => o.serverId === s.id || sameName(o.name, x.name));
  }
}
function cleanReserved(b, id) {
  const name = text(b.name), from = ipv4(b.from), to = ipv4(b.to) || from;
  if (!name) throw new Bad('Nama wajib diisi');
  if (!from) throw new Bad('IP wajib diisi');
  const a = ipNum(from), z = ipNum(to);
  if (z < a) throw new Bad('IP akhir harus lebih besar dari IP awal');
  if (z - a > 65535) throw new Bad('Rentang IP terlalu besar');
  const clash = db.reserved.find(r => r.id !== id && ipNum(r.from) <= z && ipNum(r.to) >= a);
  if (clash) throw new Bad(`Bertabrakan dengan catatan "${clash.name}" (${clash.from}${clash.to === clash.from ? '' : ' - ' + clash.to})`);
  if (from === to) assertFree(from, o => (id && o.reserved === id) || sameName(o.name, name));
  return { id: id || crypto.randomUUID(), from, to, name, note: text(b.note, 300) };
}
function tcpPorts(v) {
  const list = (Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim()).filter(Boolean).map(Number);
  if (list.some(n => !Number.isInteger(n) || n < 1 || n > 65535)) throw new Bad('Port layanan harus angka 1-65535, dipisah koma');
  return [...new Set(list)].slice(0, 12);
}
const SIZES = [8, 12, 16, 24, 48];
const emptyPort = () => ({ status: 'idle', vlan: null, serverId: null, device: '', note: '', ip: '' });
function cleanSwitch(b, old) {
  const name = text(b.name), size = Number(b.size);
  if (!name) throw new Bad('Nama switch wajib diisi');
  if (!SIZES.includes(size)) throw new Bad('Jumlah port tidak valid');
  const unit = b.unit === '' || b.unit == null ? null : Number(b.unit);
  if (unit !== null && (!Number.isInteger(unit) || unit < 1 || unit > 99)) throw new Bad('Nomor unit harus 1-99');
  if (db.switches.some(s => s !== old && s.name === name && (s.unit ?? null) === unit)) throw new Bad('Switch dengan nama dan unit ini sudah ada. Isi nomor unit yang berbeda.');
  const lost = Object.entries(old?.ports || {}).filter(([n, p]) => Number(n) > size && (p.status !== 'idle' || p.vlan || p.serverId || p.device || p.note || p.ip)).map(([n]) => n);
  if (lost.length) throw new Bad(`Port ${lost.slice(0, 8).join(', ')}${lost.length > 8 ? ' dan lainnya' : ''} masih berisi data. Kosongkan dulu sebelum mengurangi jumlah port.`);
  const ports = Object.fromEntries(Array.from({ length: size }, (_, i) => [i + 1, old?.ports[i + 1] || emptyPort()]));
  return { id: old?.id || crypto.randomUUID(), name, unit, model: text(b.model), ip: host(b.ip), size, ports };
}
function cleanServer(b, id, old) {
  const ids = new Set((old?.vms || []).map(v => v.id)); // hanya ID VM milik server ini yang boleh dipakai lagi
  const name = text(b.name);
  if (!name) throw new Bad('Nama server wajib diisi');
  const apps = (Array.isArray(b.apps) ? b.apps : []).slice(0, 40).map(a => ({ name: text(a?.name, 60), vm: a?.vm === true }));
  if (apps.some(a => !a.name)) throw new Bad('Nama aplikasi wajib diisi');
  if (new Set(apps.map(a => a.name.toLowerCase())).size !== apps.length) throw new Bad('Aplikasi ini sudah ada di server ini');
  return {
    id, name, ip: host(b.ip), role: text(b.role), os: text(b.os), location: text(b.location),
    services: tcpPorts(b.services), apps,
    vms: (Array.isArray(b.vms) ? b.vms : []).slice(0, 200).map(v => {
      const n = text(v.name);
      if (!n) throw new Bad('Nama VM wajib diisi');
      if (!apps.some(a => a.vm && a.name === v.app)) throw new Bad(`VM "${n}" harus berada di aplikasi virtualisasi seperti Hyper-V atau VMware`);
      return { id: ids.delete(v.id) ? v.id : crypto.randomUUID(), name: n, ip: host(v.ip), os: text(v.os), role: text(v.role), app: v.app };
    }),
  };
}

/* ---------- pengecekan live ---------- */
const live = new Map(); // ip -> {status, ms, fails, since, history, services}
let events = store.events();
let pendingPings = [], pendingEvents = [];
const uptime = new Map(); // ip -> {at, pct}
let lastCheck = null;
const clients = new Set();

function ping(ip) {
  const win = process.platform === 'win32';
  const args = win ? ['-n', '1', '-w', '1500', '-4', ip] : ['-c', '1', '-W', '2', ip];
  return new Promise(res => execFile('ping', args, { timeout: 6000, windowsHide: true }, (err, out = '') => {
    // Windows bisa exit 0 untuk "host unreachable"; hanya balasan ber-TTL yang dihitung hidup.
    const reply = out.split(/\r?\n/).find(l => /ttl=/i.test(l));
    if (!reply) return res(null);
    const m = reply.match(/[=<]\s*([\d.]+)\s*ms/i);
    res(m ? Number(m[1]) : 0);
  }));
}
function tcp(ip, port) {
  return new Promise(res => {
    const s = net.connect({ host: ip, port });
    const done = ok => { s.destroy(); res(ok); };
    s.setTimeout(1500, () => done(false));
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });
}
function targets() {
  const t = new Map();
  const add = (ip, name, services = []) => {
    if (!ip) return;
    const e = t.get(ip) || { ip, names: new Set(), services: new Set() };
    e.names.add(name);
    services.forEach(p => e.services.add(p));
    t.set(ip, e);
  };
  db.switches.forEach(s => add(s.ip, s.name + (s.unit ? ` unit ${s.unit}` : '')));
  db.servers.filter(s => !s.sample).forEach(s => {
    add(s.ip, s.name, s.services);
    s.vms.forEach(v => add(v.ip, v.name));
  });
  return [...t.values()];
}
async function check(t) {
  const [ms, ...svc] = await Promise.all([ping(t.ip), ...[...t.services].map(async p => [p, await tcp(t.ip, p)])]);
  let e = live.get(t.ip);
  if (!e) {
    // Lanjutkan status mati dari sebelum aplikasi dimatikan, supaya tidak tercatat dua kali.
    const last = store.lastEvent(t.ip);
    e = last?.status === 'down' ? { status: 'down', fails: 2, since: last.at, history: [] } : { status: 'unknown', fails: 0, since: null, history: [] };
  }
  const before = e.status;
  e.fails = ms === null ? e.fails + 1 : 0;
  e.ms = ms;
  // Turun hanya setelah 2x gagal supaya satu paket hilang tidak jadi alarm.
  if (ms !== null) e.status = 'up';
  else if (e.fails >= 2) e.status = 'down';
  if (e.status !== before) {
    e.since = Date.now();
    if (before !== 'unknown' || e.status === 'down') {
      const ev = { at: e.since, ip: t.ip, name: [...t.names].join(', '), status: e.status };
      events.unshift(ev);
      pendingEvents.push(ev);
      events = events.slice(0, 100);
    }
  }
  const at = Date.now();
  e.history = [...e.history, { at, ms }].slice(-HISTORY);
  pendingPings.push({ ip: t.ip, at, ms });
  e.services = Object.fromEntries(svc);
  live.set(t.ip, e);
}
let running = false, again = false;
async function round() {
  if (!interval) { live.clear(); broadcast('live', livePayload()); return; }
  if (running) { again = true; return; }
  running = true;
  try {
    const list = targets();
    const keep = new Set(list.map(t => t.ip));
    for (const ip of live.keys()) if (!keep.has(ip)) live.delete(ip);
    const queue = [...list];
    await Promise.all(Array.from({ length: 16 }, async () => { while (queue.length) await check(queue.shift()); }));
    lastCheck = Date.now();
    const p = pendingPings, v = pendingEvents;
    pendingPings = []; pendingEvents = [];
    try { store.record(p, v); } catch (e) { console.error('Riwayat gagal disimpan:', e.message); }
    for (const [ip, e] of live) {
      if (!(uptime.get(ip)?.at > lastCheck - 60000)) uptime.set(ip, { at: lastCheck, pct: store.uptime(ip) });
      e.uptime = uptime.get(ip).pct;
    }
    if (!interval) live.clear(); // dimatikan saat pengecekan masih berjalan
    broadcast('live', livePayload());
  } catch (e) { console.error('Pengecekan gagal:', e); }
  running = false;
  if (again) { again = false; round(); }
}
const livePayload = () => ({ hosts: Object.fromEntries(live), events, lastCheck, interval: interval * 1000 });
let timer;
async function loop() {
  clearTimeout(timer);
  await round();
  clearTimeout(timer);
  if (interval) timer = setTimeout(loop, interval * 1000);
}
const broadcast = (type, data) => send(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
// Detak rutin supaya Nginx tidak memutus koneksi live saat ping dimatikan.
setInterval(() => send(':\n\n'), 25000).unref();
function send(msg) {
  clients.forEach(c => { if (needLogin() && !auth.session(c.token, false)) { clients.delete(c); c.end(); } else c.write(msg); });
}

const RANGES = { '1h': [60, 1], '24h': [1440, 10], '7d': [10080, 60], '30d': [43200, 240] }; // [menit, menit per titik]

/* ---------- API ---------- */
function body(req) {
  return new Promise((res, rej) => {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) return rej(new Bad('Harus JSON'));
    let s = '';
    req.setEncoding('utf8');
    req.on('data', d => { s += d; if (s.length > 1e6) { rej(new Bad('Data terlalu besar')); req.destroy(); } });
    req.on('end', () => {
      try { const v = JSON.parse(s || '{}'); v && typeof v === 'object' ? res(v) : rej(new Bad('JSON tidak valid')); }
      catch { rej(new Bad('JSON tidak valid')); }
    });
    req.on('error', rej);
  });
}
const STATUS = { up: 'Active', idle: 'Non-active' };
const VISIBILITY = { open: 'Terbuka', locked: 'Terkunci', hidden: 'Tersembunyi' };
const serverName = id => db.servers.find(s => s.id === id)?.name || '';
const swName = s => s.name + (s.unit ? ` unit ${s.unit}` : '');
function ipRows() {
  const out = [], add = (ip, ...r) => { if (net.isIPv4(ip || '') && !ip.startsWith('127.')) out.push([ip, '', ...r]); };
  db.switches.forEach(s => add(s.ip, swName(s), 'Switch', '', ''));
  db.servers.forEach(s => {
    add(s.ip, s.name, 'Server', db.switches.flatMap(w => Object.entries(w.ports).filter(([, p]) => p.serverId === s.id).map(([n]) => `${swName(w)} port ${n}`)).join(', '), s.sample ? 'Data contoh' : '');
    s.vms.forEach(v => add(v.ip, v.name, 'VM', `Di ${s.name}`, s.sample ? 'Data contoh' : ''));
  });
  db.switches.forEach(w => Object.entries(w.ports).forEach(([n, p]) => {
    const s = db.servers.find(x => x.id === p.serverId);
    if (s?.ip !== p.ip) add(p.ip, p.device || s?.name || '', 'Perangkat', `${swName(w)} port ${n}`, p.note);
  }));
  db.reserved.forEach(r => out.push([r.from, r.to === r.from ? '' : r.to, r.name, 'Dicatat', '', r.note]));
  return out.sort((a, b) => ipNum(a[0]) - ipNum(b[0]));
}
function inventory() {
  const st = (ip, sample) => sample ? 'Data contoh' : !ip ? 'IP belum diisi' : { up: 'Hidup', down: 'Mati' }[live.get(ip)?.status] || 'Belum dicek';
  const vlan = id => db.vlans.find(v => v.id === id)?.name || '';
  return [
    { name: 'Port', head: ['Switch', 'Model', 'Port', 'Status', 'VLAN', 'Nama VLAN', 'Terhubung ke', 'IP address', 'Catatan'],
      rows: db.switches.flatMap(s => Object.entries(s.ports).map(([n, p]) => [swName(s), s.model, Number(n), STATUS[p.status], p.vlan, vlan(p.vlan), serverName(p.serverId) || p.device, p.ip || db.servers.find(x => x.id === p.serverId)?.ip, p.note])) },
    { name: 'IP address', head: ['IP address', 'Sampai', 'Nama', 'Jenis', 'Lokasi', 'Catatan'], rows: ipRows() },
    { name: 'Server', head: ['Nama', 'IP', 'Status', 'Fungsi', 'Sistem', 'Lokasi', 'Port layanan', 'Aplikasi', 'Jumlah VM'],
      rows: db.servers.map(s => [s.name, s.ip, st(s.ip, s.sample), s.role, s.os, s.location, s.services.join(', '), s.apps.map(a => a.name).join(', '), s.vms.length]) },
    { name: 'VM', head: ['Nama VM', 'IP', 'Status', 'Server', 'Aplikasi', 'Fungsi', 'Sistem'],
      rows: db.servers.flatMap(s => s.vms.map(v => [v.name, v.ip, st(v.ip, s.sample), s.name, v.app, v.role, v.os])) },
    { name: 'VLAN', head: ['VLAN', 'Nama', 'Subnet', 'Jumlah port'],
      rows: db.vlans.map(v => [v.id, v.name, v.subnet, db.switches.flatMap(s => Object.values(s.ports)).filter(p => p.vlan === v.id).length]) },
  ];
}
async function vaultRoute(method, [, action, id], b, token) {
  const r = `${method} ${action || ''}`;
  if (r === 'POST setup') return vault.setup(b.password);
  if (r === 'POST unlock') return vault.unlock(b.password);
  if (r === 'POST lock') { vault.lock(token); return {}; }
  if (r === 'POST password') { await vault.change(token, b.old, b.password); return {}; }
  if (r === 'POST items') { vault.add(token, b); return {}; }
  if (r === 'PUT items') { vault.update(token, id, b); return {}; }
  if (r === 'DELETE items') { vault.remove(token, id); return {}; }
  if (r === 'POST reveal') return vault.reveal(token, id);
  if (r === 'POST export') {
    const pw = b.includePasswords === true, list = await vault.exportAll(b.password, pw);
    return xlsx([{ name: 'Credential', head: ['Nama', 'Jenis akses', 'Perangkat', 'Tipe', 'IP address', 'Port', 'Username', ...(pw ? ['Password'] : []), 'Alamat khusus', 'Port switch', 'Catatan', 'Visibility'],
      rows: list.map(c => {
        const s = db.servers.find(x => x.id === c.serverId), v = c.vmId && s?.vms.find(x => x.id === c.vmId), t = c.vmId ? v : s;
        const sw = t ? db.switches.flatMap(w => Object.entries(w.ports).filter(([, p]) => p.serverId === s.id).map(([n]) => `${w.name}${w.unit ? ` unit ${w.unit}` : ''} port ${n}`)).join(', ') : '';
        return [c.title, c.kind, t ? t.name : c.serverId ? 'Sudah dihapus' : '', v ? `VM di ${s.name}, ${v.app}` : t ? 'Physical server' : '', t?.ip, c.port, c.username, ...(pw ? [c.password] : []), c.url, sw, c.note, VISIBILITY[c.visibility]];
      }) }]);
  }
  return null;
}
async function mutate(method, parts, b) {
  const [kind, id] = parts;
  const route = `${method} ${kind}`;
  if (route === 'PUT ports') {
    const sw = db.switches.find(s => s.id === b.switchId);
    if (!sw) throw new Bad('Switch tidak ditemukan');
    const ports = Array.isArray(b.ports) ? b.ports : [];
    if (!ports.length || ports.some(p => !Number.isInteger(p) || p < 1 || p > sw.size)) throw new Bad(`Nomor port harus 1-${sw.size}`);
    if (!['up', 'idle'].includes(b.status)) throw new Bad('Status port tidak valid');
    if (b.serverId && !db.servers.some(s => s.id === b.serverId)) throw new Bad('Server tidak ditemukan');
    const p = { status: b.status, vlan: vlanId(b.vlan), serverId: b.serverId || null, device: text(b.device), note: text(b.note, 300), ip: ipv4(b.ip) };
    if (p.ip && ports.length > 1) throw new Bad('Satu IP hanya untuk satu port');
    // Port lain dari server atau perangkat yang sama boleh memakai IP yang sama (misalnya dua kabel digabung).
    if (p.ip && sw.ports[ports[0]].ip !== p.ip) assertFree(p.ip, o => o.port === `${sw.id}:${ports[0]}` || (p.serverId && o.serverId === p.serverId) || sameName(o.name, p.device));
    ports.forEach(n => { sw.ports[n] = { ...p }; });
  } else if (route === 'POST switches') {
    db.switches.push(cleanSwitch(b));
  } else if (route === 'PUT switches' || route === 'DELETE switches') {
    const i = db.switches.findIndex(s => s.id === id);
    if (i < 0) throw new Bad('Switch tidak ditemukan');
    if (method === 'PUT') db.switches[i] = cleanSwitch(b, db.switches[i]);
    else db.switches.splice(i, 1);
  } else if (route === 'POST servers') {
    const s = cleanServer(b, crypto.randomUUID());
    assertServerIps(s);
    db.servers.push(s);
  } else if (route === 'PUT servers') {
    const i = db.servers.findIndex(s => s.id === id);
    if (i < 0) throw new Bad('Server tidak ditemukan');
    const s = cleanServer(b, id, db.servers[i]);
    assertServerIps(s, db.servers[i]);
    db.servers[i] = s;
  } else if (route === 'DELETE servers') {
    db.servers = db.servers.filter(s => s.id !== id);
    db.switches.forEach(s => Object.values(s.ports).forEach(p => { if (p.serverId === id) p.serverId = null; }));
  } else if (route === 'POST reserved') {
    db.reserved.push(cleanReserved(b));
  } else if (route === 'PUT reserved' || route === 'DELETE reserved') {
    const i = db.reserved.findIndex(r => r.id === id);
    if (i < 0) throw new Bad('Catatan IP tidak ditemukan');
    if (method === 'PUT') db.reserved[i] = cleanReserved(b, id);
    else db.reserved.splice(i, 1);
  } else if (route === 'PUT vlans') {
    const list = (Array.isArray(b.vlans) ? b.vlans : []).map(v => {
      const n = vlanId(v.id);
      if (!n) throw new Bad('Nomor VLAN wajib diisi');
      const old = db.vlans.find(o => o.id === n);
      const out = { id: n, name: text(v.name), subnet: subnet(v.subnet, old?.subnet) };
      if (old?.sample && old.name === out.name && old.subnet === out.subnet) out.sample = true;
      return out;
    });
    if (new Set(list.map(v => v.id)).size !== list.length) throw new Bad('Ada nomor VLAN yang dobel');
    db.vlans = list.sort((a, c) => a.id - c.id);
  } else if (route === 'DELETE samples') {
    const gone = new Set(db.servers.filter(s => s.sample).map(s => s.id));
    db.servers = db.servers.filter(s => !s.sample);
    db.vlans = db.vlans.filter(v => !v.sample);
    db.switches.forEach(s => Object.values(s.ports).forEach(p => {
      if (p.sample) { p.status = 'idle'; p.vlan = null; p.serverId = null; p.device = ''; p.ip = ''; delete p.sample; }
      if (gone.has(p.serverId)) p.serverId = null;
    }));
  } else return false;
  return true;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const SECURE = TLS || PROXY;
const COOKIE = SECURE ? '__Host-idn' : 'idn';
const cookie = (v, age) => `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${SECURE ? '; Secure' : ''}`;
const readCookie = req => (req.headers.cookie || '').split(';').map(c => c.trim()).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1) || '';
async function accountRoute(method, p, b, user, token, ip) {
  if (method === 'POST' && p === '/api/me/password') { await auth.changeOwn(token, user.name, b.old, b.password, ip); return {}; }
  if (!p.startsWith('/api/users')) return null;
  if (!user.admin) throw new Bad('Hanya admin yang bisa mengatur pengguna');
  const name = p.split('/')[3];
  if (method === 'POST' && !name) await auth.add(b.name, b.password, b.admin === true);
  else if (method === 'PUT' && name) await auth.setPassword(name, b.password);
  else if (method === 'DELETE' && name) { if (name === user.name) throw new Bad('Tidak bisa menghapus akun sendiri'); auth.remove(name); }
  else return null;
  return {};
}
async function handler(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (SECURE) res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; form-action 'self'; base-uri 'none'");
  const json = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)); };
  try {
    // Cegah situs lain mengakses lewat DNS rebinding saat hanya untuk komputer ini.
    if (LOCAL && !PROXY && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return json(403, { error: 'Host ditolak' });
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    const ip = (PROXY && (req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',').pop().trim())) || req.socket.remoteAddress || '', token = readCookie(req);
    const guarded = needLogin(), user = guarded ? auth.session(token, p !== '/api/me') : null;
    if (p === '/api/login' && req.method === 'POST') {
      if (PROXY && req.headers['x-forwarded-proto'] !== 'https' && !String(req.headers.origin || '').startsWith('https://')) return json(403, { error: 'Buka lewat alamat https:// supaya password tidak terkirim polos.' });
      const b = await body(req);
      if (!auth.any()) return json(403, { error: 'Belum ada pengguna. Buat admin dulu di server, lihat PANDUAN-AAPANEL.md.' });
      const t = await auth.login(b.name, b.password, ip);
      res.setHeader('Set-Cookie', cookie(t, auth.IDLE / 1000));
      return json(200, { ok: true });
    }
    if (guarded && !user) {
      if (p.startsWith('/api/')) return json(401, { error: 'Sesi habis. Silakan masuk lagi.' });
      if (p === '/' || p === '/index.html') { res.writeHead(302, { Location: '/login.html', 'Cache-Control': 'no-store' }); return res.end(); }
    }
    if (p === '/api/me' && req.method === 'GET') return json(200, { login: guarded, ...user });
    if (p === '/api/users' && req.method === 'GET') return user?.admin ? json(200, auth.list()) : json(403, { error: 'Hanya admin' });
    if (user && p === '/api/logout' && req.method === 'POST') {
      await body(req);
      auth.logout(token);
      res.setHeader('Set-Cookie', cookie('', 0));
      return json(200, { ok: true });
    }
    if (user && (p.startsWith('/api/users') || p === '/api/me/password')) {
      const out = await accountRoute(req.method, p, await body(req), user, token, ip);
      return out ? json(200, out) : json(404, { error: 'Tidak ditemukan' });
    }
    if (p === '/api/state' && req.method === 'GET') return json(200, { db, live: livePayload() });
    if (p === '/api/stream' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.write(`event: db\ndata: ${JSON.stringify(db)}\n\nevent: live\ndata: ${JSON.stringify(livePayload())}\n\n`);
      res.token = token;
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (p === '/api/history' && req.method === 'GET') {
      const r = RANGES[url.searchParams.get('range')];
      if (!r) throw new Bad('Rentang tidak valid');
      return json(200, { minutes: r[0], step: r[1], points: store.history(url.searchParams.get('ip') || '', ...r) });
    }
    const sendXlsx = buf => { res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Cache-Control': 'no-store' }); res.end(buf); };
    if (p === '/api/export' && req.method === 'GET') return sendXlsx(xlsx(inventory()));
    if (p === '/api/vault' || p.startsWith('/api/vault/')) {
      // Lewat jaringan, brankas hanya boleh dibuka dengan HTTPS dan sudah login.
      if (!(SECURE && user) && (!/^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(req.socket.remoteAddress || '') || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || ''))) return json(403, { error: 'Credential hanya bisa dibuka dari komputer yang menjalankan aplikasi ini.' });
      const vtoken = String(req.headers['x-vault'] || '');
      if (req.method === 'GET') return json(200, vault.list(vtoken));
      const out = await vaultRoute(req.method, p.slice(5).split('/'), await body(req), vtoken);
      return Buffer.isBuffer(out) ? sendXlsx(out) : out ? json(200, out) : json(404, { error: 'Tidak ditemukan' });
    }
    if (p.startsWith('/api/')) {
      const b = await body(req);
      if (p === '/api/interval' && req.method === 'PUT') {
        if (!INTERVALS.includes(b.seconds)) throw new Bad('Pilihan ping tidak valid');
        store.setInterval(b.seconds);
        interval = b.seconds;
        loop();
        return json(200, { ok: true });
      }
      const backup = structuredClone(db);
      try {
        if (!await mutate(req.method, p.slice(5).split('/'), b)) return json(404, { error: 'Tidak ditemukan' });
        store.save(db);
      } catch (e) { db = backup; throw e; }
      broadcast('db', db);
      round();
      return json(200, { ok: true });
    }
    if (req.method !== 'GET') return json(405, { error: 'Metode ditolak' });
    const file = path.join(PUBLIC, p === '/' ? 'index.html' : p);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return json(404, { error: 'Tidak ditemukan' });
    res.writeHead(200, { 'Content-Type': (TYPES[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if ((e instanceof vault.VaultError || e instanceof auth.AuthError) && !res.headersSent) return json(e.code, { error: e.message });
    if (!(e instanceof Bad)) console.error(e);
    if (!res.headersSent) json(e instanceof Bad ? 400 : 500, { error: e instanceof Bad ? e.message : 'Kesalahan server' });
  }
}
const server = TLS ? https.createServer(TLS, handler) : http.createServer(handler);
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} sudah dipakai. Mungkin aplikasinya sudah berjalan.` : e);
  process.exit(1);
});
store.prune();
setInterval(store.prune, 6 * 3600e3).unref();
server.listen(PORT, HOST, () => {
  console.log(`IDN Network Monitor: ${TLS ? 'https' : 'http'}://${LOCAL ? 'localhost' : HOST}:${PORT}`);
  if (needLogin() && !auth.any()) console.log('Belum ada pengguna. Buat admin pertama: node manage.js add-user <nama> --admin');
  loop();
});
