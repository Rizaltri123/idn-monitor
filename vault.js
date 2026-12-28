// Brankas credential. Isi rahasia dienkripsi AES-256-GCM dengan kunci acak (DEK);
// DEK sendiri dibungkus kunci turunan master password (scrypt). Master password tidak pernah disimpan.
const crypto = require('crypto');

const IDLE = Number(process.env.VAULT_IDLE_MS) || 5 * 60 * 1000;
const KDF = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const VIS = ['open', 'locked', 'hidden'];

class VaultError extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }

const derive = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw.normalize('NFKC'), salt, 32, KDF, (e, k) => (e ? no(e) : ok(k))));
function seal(key, plain, aad) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
}
function unseal(key, data, aad) {
  const b = Buffer.from(data), d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]);
}

module.exports = function vault(sql) {
  sql.exec(`
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS vault_meta (id INTEGER PRIMARY KEY CHECK (id = 1), salt BLOB NOT NULL, wrapped BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS credentials (id TEXT PRIMARY KEY, visibility TEXT NOT NULL, public TEXT, secret BLOB NOT NULL, updated INTEGER NOT NULL);
  `);
  const meta = () => sql.prepare('SELECT salt, wrapped FROM vault_meta WHERE id = 1').get();
  const rows = () => sql.prepare('SELECT * FROM credentials').all();
  const sessions = new Map(); // token -> {key, until}
  let fails = 0, blockedUntil = 0;

  const drop = t => { sessions.get(t)?.key.fill(0); sessions.delete(t); };
  setInterval(() => { for (const [t, s] of sessions) if (s.until < Date.now()) drop(t); }, 5000).unref();

  function start(key) {
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(token, { key: Buffer.from(key), until: Date.now() + IDLE });
    return { token, until: Date.now() + IDLE };
  }
  function session(token, touch) {
    const s = sessions.get(token);
    if (!s || s.until < Date.now()) { if (s) drop(token); return null; }
    if (touch) s.until = Date.now() + IDLE;
    return s;
  }
  const need = token => { const s = session(token, true); if (!s) throw new VaultError('Brankas terkunci. Masukkan master password.', 401); return s; };

  async function dek(password) {
    const m = meta();
    if (!m) throw new VaultError('Master password belum dibuat');
    const wait = blockedUntil - Date.now();
    if (wait > 0) throw new VaultError(`Terlalu banyak percobaan salah. Coba lagi dalam ${Math.ceil(wait / 1000)} detik.`, 429);
    // Dihitung gagal dulu, supaya percobaan yang dikirim bersamaan tetap kena batas.
    if (++fails >= 5) blockedUntil = Date.now() + Math.min(30 * 2 ** (fails - 5), 900) * 1000;
    const kek = await derive(String(password ?? ''), m.salt);
    try {
      const key = unseal(kek, m.wrapped, 'dek');
      fails = 0; blockedUntil = 0;
      return key;
    } catch { throw new VaultError('Master password salah', 403); }
  }
  async function wrap(key, password) {
    const pw = String(password ?? '');
    if (pw.length < 10) throw new VaultError('Master password minimal 10 karakter');
    if (pw.length > 200) throw new VaultError('Master password terlalu panjang');
    const salt = crypto.randomBytes(16);
    return { salt, wrapped: seal(await derive(pw, salt), key, 'dek') };
  }
  const open = (key, r) => JSON.parse(unseal(key, r.secret, r.id).toString('utf8'));
  // Kolom yang boleh terbaca tanpa kunci, sesuai visibility. Password tidak pernah termasuk.
  const publicPart = (v, c) => v === 'hidden' ? null : JSON.stringify({ title: c.title, serverId: c.serverId, vmId: c.vmId, kind: c.kind, port: c.port, ...(v === 'open' ? { username: c.username, url: c.url } : {}) });

  function put(key, id, body, old) {
    const t = (k, max = 200) => String(body[k] ?? '').trim().slice(0, max);
    const c = { title: t('title'), serverId: t('serverId') || null, kind: t('kind', 60), username: t('username'), url: t('url', 500), note: t('note', 1000),
      password: String(body.password ?? '').slice(0, 1000) || old?.password || '' };
    c.vmId = c.serverId && t('vmId') || null;
    c.port = t('port') ? Number(t('port')) : null;
    if (c.port !== null && !(Number.isInteger(c.port) && c.port >= 1 && c.port <= 65535)) throw new VaultError('Port harus angka 1 sampai 65535');
    if (!c.title) throw new VaultError('Nama credential wajib diisi');
    if (!c.password) throw new VaultError('Password wajib diisi');
    if (!VIS.includes(body.visibility)) throw new VaultError('Visibility tidak valid');
    sql.prepare('INSERT OR REPLACE INTO credentials VALUES (?,?,?,?,?)').run(id, body.visibility, publicPart(body.visibility, c), seal(key, JSON.stringify(c), id), Date.now());
  }
  const find = id => { const r = sql.prepare('SELECT * FROM credentials WHERE id = ?').get(id); if (!r) throw new VaultError('Credential tidak ditemukan', 404); return r; };

  return {
    VaultError,
    list(token) {
      const s = session(token, false), all = rows();
      const items = all.filter(r => s || r.visibility !== 'hidden').map(r => {
        const base = { id: r.id, visibility: r.visibility, updated: r.updated };
        if (!s) return { ...base, ...JSON.parse(r.public) };
        const { password, ...rest } = open(s.key, r);
        return { ...base, ...rest };
      }).sort((a, b) => a.title.localeCompare(b.title, 'id'));
      return { ready: !!meta(), unlocked: !!s, until: s?.until ?? null, items, hidden: all.length - items.length };
    },
    async setup(password) {
      if (meta()) throw new VaultError('Master password sudah ada');
      const key = crypto.randomBytes(32), w = await wrap(key, password);
      if (meta()) throw new VaultError('Master password sudah ada');
      sql.prepare('INSERT INTO vault_meta VALUES (1, ?, ?)').run(w.salt, w.wrapped);
      return start(key);
    },
    async unlock(password) { return start(await dek(password)); },
    lock(token) { drop(token); },
    async change(token, oldPw, newPw) {
      need(token);
      const w = await wrap(await dek(oldPw), newPw);
      sql.prepare('UPDATE vault_meta SET salt = ?, wrapped = ? WHERE id = 1').run(w.salt, w.wrapped);
      for (const t of [...sessions.keys()]) if (t !== token) drop(t);
    },
    add(token, body) { put(need(token).key, crypto.randomUUID(), body); },
    update(token, id, body) { const s = need(token), r = find(id); put(s.key, id, body, open(s.key, r)); },
    remove(token, id) { need(token); find(id); sql.prepare('DELETE FROM credentials WHERE id = ?').run(id); },
    reveal(token, id) { const s = need(token); return { password: open(s.key, find(id)).password, until: s.until }; },
    // Export selalu minta master password lagi, walau brankas sedang terbuka.
    async exportAll(password, withPasswords) {
      const key = await dek(password);
      return rows().map(r => { const c = open(key, r); if (!withPasswords) delete c.password; return { ...c, visibility: r.visibility }; }).sort((a, b) => a.title.localeCompare(b.title, 'id'));
    },
  };
};
