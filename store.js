// Penyimpanan SQLite (bawaan Node, tanpa instalasi).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const KEEP_DAYS = 90; // riwayat ping yang disimpan

module.exports = function open(file, initial) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sql = new DatabaseSync(file);
  sql.exec(`
    PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS switches (id TEXT PRIMARY KEY, pos INTEGER, name TEXT NOT NULL, unit INTEGER, model TEXT, ip TEXT, size INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS vlans (id INTEGER PRIMARY KEY, name TEXT, subnet TEXT, sample INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS servers (id TEXT PRIMARY KEY, pos INTEGER, name TEXT NOT NULL, ip TEXT, role TEXT, os TEXT, location TEXT, services TEXT, sample INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS vms (server_id TEXT NOT NULL REFERENCES servers(id), pos INTEGER, name TEXT NOT NULL, ip TEXT, os TEXT, role TEXT, PRIMARY KEY (server_id, pos));
    CREATE TABLE IF NOT EXISTS ports (switch_id TEXT NOT NULL REFERENCES switches(id), port INTEGER NOT NULL, status TEXT NOT NULL, vlan INTEGER, server_id TEXT REFERENCES servers(id), device TEXT, note TEXT, sample INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (switch_id, port));
    CREATE TABLE IF NOT EXISTS ping_minute (ip TEXT NOT NULL, minute INTEGER NOT NULL, ok INTEGER NOT NULL, fail INTEGER NOT NULL, sum_ms REAL NOT NULL, max_ms REAL, PRIMARY KEY (ip, minute)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, ip TEXT NOT NULL, name TEXT, status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  if (!sql.prepare('PRAGMA table_info(ports)').all().some(c => c.name === 'ip')) sql.exec("ALTER TABLE ports ADD COLUMN ip TEXT NOT NULL DEFAULT ''");
  if (!sql.prepare('PRAGMA table_info(servers)').all().some(c => c.name === 'apps')) sql.exec("ALTER TABLE servers ADD COLUMN apps TEXT NOT NULL DEFAULT '[]'");
  if (!sql.prepare('PRAGMA table_info(vms)').all().some(c => c.name === 'app')) sql.exec("ALTER TABLE vms ADD COLUMN app TEXT NOT NULL DEFAULT ''");
  // ID tetap untuk tiap VM, supaya credential tetap tertaut walau VM ganti nama atau IP.
  if (!sql.prepare('PRAGMA table_info(vms)').all().some(c => c.name === 'id')) sql.exec("ALTER TABLE vms ADD COLUMN id TEXT NOT NULL DEFAULT ''");
  const giveIds = () => sql.prepare("SELECT server_id, pos FROM vms WHERE id = ''").all().forEach(v => sql.prepare('UPDATE vms SET id = ? WHERE server_id = ? AND pos = ?').run(crypto.randomUUID(), v.server_id, v.pos));
  sql.exec('CREATE TABLE IF NOT EXISTS reserved (id TEXT PRIMARY KEY, ip_from TEXT NOT NULL, ip_to TEXT NOT NULL, name TEXT NOT NULL, note TEXT)');
  const tx = fn => {
    sql.exec('BEGIN IMMEDIATE');
    try { fn(); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; }
  };
  const q = s => sql.prepare(s);
  const ins = {
    sw: q('INSERT INTO switches VALUES (?,?,?,?,?,?,?)'), vlan: q('INSERT INTO vlans VALUES (?,?,?,?)'),
    srv: q('INSERT INTO servers (id, pos, name, ip, role, os, location, services, sample, apps) VALUES (?,?,?,?,?,?,?,?,?,?)'), vm: q('INSERT INTO vms (server_id, pos, name, ip, os, role, app, id) VALUES (?,?,?,?,?,?,?,?)'),
    port: q('INSERT INTO ports (switch_id, port, status, vlan, server_id, device, note, sample, ip) VALUES (?,?,?,?,?,?,?,?,?)'),
    res: q('INSERT INTO reserved VALUES (?,?,?,?,?)'),
    event: q('INSERT INTO events (at, ip, name, status) VALUES (?,?,?,?)'),
    ping: q(`INSERT INTO ping_minute VALUES (?,?,?,?,?,?) ON CONFLICT (ip, minute) DO UPDATE SET
      ok = ok + excluded.ok, fail = fail + excluded.fail, sum_ms = sum_ms + excluded.sum_ms, max_ms = MAX(COALESCE(max_ms, 0), COALESCE(excluded.max_ms, 0))`),
  };
  const save = db => tx(() => {
    sql.exec('DELETE FROM ports; DELETE FROM vms; DELETE FROM servers; DELETE FROM vlans; DELETE FROM switches; DELETE FROM reserved;');
    (db.reserved || []).forEach(r => ins.res.run(r.id, r.from, r.to, r.name, r.note));
    db.vlans.forEach(v => ins.vlan.run(v.id, v.name, v.subnet, v.sample ? 1 : 0));
    db.servers.forEach((s, i) => {
      ins.srv.run(s.id, i, s.name, s.ip, s.role, s.os, s.location, JSON.stringify(s.services), s.sample ? 1 : 0, JSON.stringify(s.apps || []));
      s.vms.forEach((v, j) => ins.vm.run(s.id, j, v.name, v.ip, v.os, v.role, v.app || '', v.id || crypto.randomUUID()));
    });
    db.switches.forEach((s, i) => {
      ins.sw.run(s.id, i, s.name, s.unit ?? null, s.model, s.ip, s.size);
      for (const [n, p] of Object.entries(s.ports)) ins.port.run(s.id, Number(n), p.status, p.vlan ?? null, p.serverId ?? null, p.device, p.note, p.sample ? 1 : 0, p.ip || '');
    });
  });
  const flag = (o, s) => (s ? { ...o, sample: true } : o);
  // VM dari versi lama belum punya aplikasi: dimasukkan ke aplikasi sesuai sistem servernya.
  const homeless = s => {
    const lost = s.vms.filter(v => !v.app);
    if (!lost.length) return s;
    const name = /esxi|proxmox|hyper-?v|vmware|virtualbox|kvm/i.test(s.os) ? s.os : 'Virtualisasi';
    const app = s.apps.find(a => a.vm) || { name, vm: true };
    if (!s.apps.includes(app)) s.apps.push(app);
    lost.forEach(v => { v.app = app.name; });
    return s;
  };
  const load = () => ({
    switches: q('SELECT * FROM switches ORDER BY pos').all().map(s => ({
      id: s.id, name: s.name, unit: s.unit, model: s.model, ip: s.ip, size: s.size,
      ports: Object.fromEntries(q('SELECT * FROM ports WHERE switch_id = ? ORDER BY port').all(s.id).map(p =>
        [p.port, flag({ status: p.status, vlan: p.vlan, serverId: p.server_id, device: p.device, note: p.note, ip: p.ip }, p.sample)])),
    })),
    reserved: q('SELECT id, ip_from AS "from", ip_to AS "to", name, note FROM reserved').all().map(r => ({ ...r })),
    vlans: q('SELECT * FROM vlans ORDER BY id').all().map(v => flag({ id: v.id, name: v.name, subnet: v.subnet }, v.sample)),
    servers: q('SELECT * FROM servers ORDER BY pos').all().map(s => flag({
      id: s.id, name: s.name, ip: s.ip, role: s.role, os: s.os, location: s.location, services: JSON.parse(s.services), apps: JSON.parse(s.apps),
      vms: q('SELECT id, name, ip, os, role, app FROM vms WHERE server_id = ? ORDER BY pos').all(s.id).map(v => ({ ...v })),
    }, s.sample)).map(homeless),
  });
  // Data awal hanya diisi sekali, jadi menghapus semua switch tidak memunculkannya lagi.
  if (!q("SELECT 1 FROM settings WHERE key = 'seeded'").get()) {
    if (!q('SELECT 1 FROM switches LIMIT 1').get()) save(initial());
    q("INSERT INTO settings VALUES ('seeded', '1')").run();
  }

  // Sekali saja: status kini hanya aktif/mati, dan port yang belum diisi menjadi mati. Salinan lama disimpan dulu.
  if (!q("SELECT 1 FROM settings WHERE key = 'ports_v2'").get()) {
    const empty = "vlan IS NULL AND server_id IS NULL AND COALESCE(device, '') = '' AND COALESCE(note, '') = ''";
    if (q(`SELECT 1 FROM ports WHERE status = 'mark' OR (status <> 'idle' AND ${empty}) LIMIT 1`).get()) {
      const copy = path.join(path.dirname(file), 'sebelum-status-baru.db');
      if (!fs.existsSync(copy)) q('VACUUM INTO ?').run(copy);
    }
    tx(() => {
      sql.exec(`UPDATE ports SET status = 'idle' WHERE ${empty}; UPDATE ports SET status = 'up' WHERE status = 'mark'`);
      q("INSERT INTO settings VALUES ('ports_v2', '1')").run();
    });
  }

  giveIds();

  const up24 = q('SELECT SUM(ok) ok, SUM(ok + fail) n FROM ping_minute WHERE ip = ? AND minute >= ?');
  const hist = q(`SELECT minute - minute % CAST(? AS INTEGER) AS m, SUM(ok) ok, SUM(fail) fail, SUM(sum_ms) / NULLIF(SUM(ok), 0) AS avg, MAX(max_ms) AS max
    FROM ping_minute WHERE ip = ? AND minute >= ? GROUP BY m ORDER BY m`);
  const minute = () => Math.floor(Date.now() / 60000);
  return {
    sql, load, save,
    getInterval: () => { const r = q("SELECT value FROM settings WHERE key = 'ping_interval'").get(); return r ? Number(r.value) : null; },
    setInterval: n => q("INSERT OR REPLACE INTO settings VALUES ('ping_interval', ?)").run(String(n)),
    record: (results, events) => tx(() => {
      results.forEach(r => ins.ping.run(r.ip, Math.floor(r.at / 60000), r.ms === null ? 0 : 1, r.ms === null ? 1 : 0, r.ms || 0, r.ms));
      events.forEach(e => ins.event.run(e.at, e.ip, e.name, e.status));
    }),
    events: () => q('SELECT at, ip, name, status FROM events ORDER BY id DESC LIMIT 100').all(),
    lastEvent: ip => q('SELECT at, status FROM events WHERE ip = ? ORDER BY id DESC LIMIT 1').get(ip),
    uptime: ip => { const r = up24.get(ip, minute() - 1440); return r.n ? r.ok / r.n * 100 : null; },
    history: (ip, minutes, step) => hist.all(step, ip, minute() - minutes + 1),
    prune: () => q('DELETE FROM ping_minute WHERE minute < ?').run(minute() - KEEP_DAYS * 1440),
    close: () => sql.close(),
  };
};
