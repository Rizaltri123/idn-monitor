// Login pengguna. Password disimpan sebagai hash scrypt; sesi hanya di memori (restart = login ulang).
const crypto = require('crypto');

const IDLE = 12 * 3600e3;
const KDF = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
class AuthError extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }
const derive = (pw, salt) => new Promise((ok, no) => crypto.scrypt(String(pw ?? '').slice(0, 200).normalize('NFKC'), salt, 32, KDF, (e, k) => (e ? no(e) : ok(k))));

module.exports = function auth(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS users (name TEXT PRIMARY KEY, salt BLOB NOT NULL, hash BLOB NOT NULL, admin INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1)');
  const sessions = new Map(), tries = new Map();
  const get = name => sql.prepare('SELECT * FROM users WHERE name = ?').get(name);
  const norm = name => String(name ?? '').trim().toLowerCase();
  const admins = () => sql.prepare('SELECT COUNT(*) n FROM users WHERE admin = 1').get().n;
  const dummy = crypto.randomBytes(16);
  setInterval(() => {
    const now = Date.now();
    for (const [t, s] of sessions) if (s.until < now) sessions.delete(t);
    for (const [k, t] of tries) if (t.at < now - 3600e3) tries.delete(k);
  }, 60000).unref();

  // Dihitung gagal sebelum password dicek, supaya percobaan serentak tetap kena batas.
  function throttle(key, limit) {
    const now = Date.now(), t = tries.get(key) || { n: 0, until: 0, at: now };
    if (t.until > now) throw new AuthError(`Terlalu banyak percobaan. Coba lagi dalam ${Math.ceil((t.until - now) / 1000)} detik.`, 429);
    t.n++; t.at = now;
    if (t.n >= limit) t.until = now + Math.min(30 * 2 ** (t.n - limit), 900) * 1000;
    tries.set(key, t);
  }
  async function verify(name, password) {
    const u = get(name), h = await derive(password, u ? u.salt : dummy);
    return u && crypto.timingSafeEqual(h, Buffer.from(u.hash)) ? u : null;
  }
  async function hash(password) {
    const pw = String(password ?? '');
    if (pw.length < 10) throw new AuthError('Password minimal 10 karakter');
    if (pw.length > 200) throw new AuthError('Password terlalu panjang');
    const salt = crypto.randomBytes(16);
    return { salt, hash: await derive(pw, salt) };
  }
  return {
    AuthError, IDLE,
    any: () => !!sql.prepare('SELECT 1 FROM users LIMIT 1').get(),
    list: () => sql.prepare('SELECT name, admin FROM users ORDER BY name').all().map(u => ({ name: u.name, admin: !!u.admin })),
    async login(name, password, ip) {
      name = norm(name);
      throttle('ip ' + ip, 8); throttle('user ' + name, 20);
      const u = await verify(name, password);
      if (!u) throw new AuthError('Nama pengguna atau password salah', 401);
      tries.delete('ip ' + ip); tries.delete('user ' + name);
      const token = crypto.randomBytes(32).toString('base64url');
      sessions.set(token, { name: u.name, version: u.version, until: Date.now() + IDLE });
      return token;
    },
    // Dicek ke database tiap kali: pengguna yang dihapus atau ganti password langsung keluar.
    session(token, touch = true) {
      const s = sessions.get(token);
      if (!s) return null;
      const u = get(s.name);
      if (s.until < Date.now() || !u || u.version !== s.version) { sessions.delete(token); return null; }
      if (touch) s.until = Date.now() + IDLE;
      return { name: u.name, admin: !!u.admin };
    },
    logout: token => { sessions.delete(token); },
    async add(name, password, admin) {
      name = norm(name);
      if (!/^[a-z0-9][a-z0-9._-]{1,39}$/.test(name)) throw new AuthError('Nama pengguna: 2-40 karakter, huruf kecil, angka, titik, strip');
      const h = await hash(password);
      if (get(name)) throw new AuthError('Nama pengguna sudah ada');
      sql.prepare('INSERT INTO users (name, salt, hash, admin) VALUES (?,?,?,?)').run(name, h.salt, h.hash, admin ? 1 : 0);
    },
    async setPassword(name, password) {
      name = norm(name);
      if (!get(name)) throw new AuthError('Pengguna tidak ditemukan', 404);
      const h = await hash(password);
      sql.prepare('UPDATE users SET salt = ?, hash = ?, version = version + 1 WHERE name = ?').run(h.salt, h.hash, name);
    },
    async changeOwn(token, name, old, password, ip) {
      throttle('ip ' + ip, 8);
      if (!await verify(name, old)) throw new AuthError('Password sekarang salah', 403);
      tries.delete('ip ' + ip);
      await this.setPassword(name, password);
      const s = sessions.get(token);
      if (s) s.version = get(name).version;
    },
    remove(name) {
      const u = get(norm(name));
      if (!u) throw new AuthError('Pengguna tidak ditemukan', 404);
      if (u.admin && admins() < 2) throw new AuthError('Admin terakhir tidak bisa dihapus');
      sql.prepare('DELETE FROM users WHERE name = ?').run(u.name);
    },
  };
};
