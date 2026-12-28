'use strict';
/* ---------- halaman credential ----------
   Kunci sesi hanya disimpan di memori halaman ini: refresh atau tutup tab = terkunci lagi. */
const vlt = { token: '', data: null, shown: null, timer: 0, hide: 0, q: '' };
const VIS_LABEL = { open: 'Terbuka', locked: 'Terkunci', hidden: 'Tersembunyi' };
const SHOW_SECONDS = 20;

async function vapi(method, url = '', body) {
  let r;
  try { r = await fetch('/api/vault' + url, { method, headers: { 'Content-Type': 'application/json', 'X-Vault': vlt.token }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }); }
  catch { throw new Error('Aplikasi server tidak merespons. Pastikan aplikasinya masih berjalan.'); }
  if ((r.headers.get('content-type') || '').includes('spreadsheet')) return r.blob();
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 401) { vlt.token = ''; vlt.shown = null; loadVault().catch(() => {}); } throw new Error(j.error || 'Gagal'); }
  return j;
}
async function loadVault() {
  vlt.data = await vapi('GET');
  clearTimeout(vlt.timer);
  if (vlt.data.unlocked) vlt.timer = setTimeout(loadVault, Math.max(500, vlt.data.until - Date.now() + 500));
  else { vlt.token = ''; vlt.shown = null; }
  if (ui.view === 'vault') render();
}
async function lockVault() { try { await vapi('POST', '/lock'); } finally { vlt.token = ''; vlt.shown = null; await loadVault(); } }

const pwField = (label, name, extra = {}, hint) => field(label, name, '', { type: 'password', required: true, autocomplete: name === 'password' ? 'off' : 'new-password', ...extra }, hint);

// Minta master password bila terkunci, lalu lanjutkan aksi yang tadi diklik.
function withUnlock(next) {
  if (vlt.token && vlt.data?.unlocked) return next();
  openForm('Masukkan master password', [pwField('Master password', 'password', { autofocus: true })], async d => {
    vlt.token = (await vapi('POST', '/unlock', { password: d.password })).token;
    await loadVault();
    setTimeout(() => Promise.resolve(next?.()).catch(() => {}), 0);
  }, { ok: 'Buka kunci' });
}
async function reveal(id) {
  const r = await vapi('POST', '/reveal/' + id);
  clearTimeout(vlt.hide);
  vlt.shown = { id, password: r.password };
  vlt.hide = setTimeout(() => { vlt.shown = null; if (ui.view === 'vault') render(); }, SHOW_SECONDS * 1000);
  await loadVault();
}
async function copySecret(id, btn) {
  const r = await vapi('POST', '/reveal/' + id);
  await navigator.clipboard.writeText(r.password);
  // Tabel bisa sudah digambar ulang setelah membuka kunci, jadi cari tombolnya lagi.
  const b = btn.isConnected ? btn : document.querySelector(`[data-copy="${id}"]`);
  if (b) { b.textContent = 'Tersalin'; setTimeout(() => { b.textContent = 'Salin'; }, 1500); }
}
function editCredential(c, serverId) {
  withUnlock(() => {
    const cur = c && (vlt.data.items.find(x => x.id === c.id) || c);
    const pw = h('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: !cur });
    openForm(cur ? `Edit ${cur.title}` : 'Tambah credential', [
      h('div.two', {}, field('Nama', 'title', cur?.title, { required: true, placeholder: 'Contoh: Admin SRV-DB' }), select('Server', 'serverId', cur?.serverId || serverId || '', [['', 'Tidak terkait server'], ...db.servers.map(s => [s.id, s.name])])),
      h('div.two', {}, field('Username', 'username', cur?.username), h('label.f', {}, 'Password', pw, cur && h('small', {}, 'Kosongkan jika tidak diganti.'))),
      h('label.check', {}, h('input', { type: 'checkbox', onchange: e => { pw.type = e.target.checked ? 'text' : 'password'; } }), 'Tampilkan password yang diketik'),
      h('div.two', {}, field('Jenis', 'kind', cur?.kind, { placeholder: 'Windows, SSH, database, web' }), field('Alamat', 'url', cur?.url, { placeholder: 'https:// atau IP' })),
      field('Catatan', 'note', cur?.note),
      select('Visibility saat brankas terkunci', 'visibility', cur?.visibility || 'locked', [['open', 'Terbuka: nama, server, dan username terlihat'], ['locked', 'Terkunci: hanya nama dan server terlihat'], ['hidden', 'Tersembunyi: tidak muncul sama sekali']]),
      h('p.soft.small', {}, 'Password selalu butuh master password, apa pun visibility-nya.'),
    ], async d => { await vapi(cur ? 'PUT' : 'POST', '/items' + (cur ? '/' + cur.id : ''), d); await loadVault(); },
    { del: cur && (() => openForm(`Hapus ${cur.title}?`, [h('p', {}, 'Username dan password ini dihapus permanen dan tidak bisa dikembalikan.')], async () => { await vapi('DELETE', '/items/' + cur.id); await loadVault(); }, { ok: 'Hapus credential' })) });
  });
}
function changeMaster() {
  withUnlock(() => openForm('Ganti master password', [pwField('Master password sekarang', 'old', { autocomplete: 'off' }), pwField('Master password baru', 'password', { minlength: 10, autocomplete: 'new-password' }, 'Minimal 10 karakter.'), pwField('Ulangi yang baru', 'again')],
    async d => { if (d.password !== d.again) throw new Error('Password baru tidak sama'); await vapi('POST', '/password', { old: d.old, password: d.password }); }, { ok: 'Ganti password' }));
}
function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: `${name}-${new Date().toLocaleDateString('sv-SE')}.xlsx` });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function exportCredentials() {
  openForm('Export credential ke Excel', [
    h('label.check', {}, h('input', { type: 'checkbox', name: 'inc' }), h('span', {}, h('b', {}, 'Sertakan password'), h('br'), 'Password tertulis apa adanya di file Excel. Siapa pun yang memegang filenya bisa membacanya.')),
    pwField('Master password', 'password'),
  ], async d => download(await vapi('POST', '/export', { password: d.password, includePasswords: d.inc === 'on' }), 'credential'), { ok: 'Export Excel' });
}
async function exportInventory() {
  const r = await fetch('/api/export'); if (!r.ok) throw new Error('Export gagal');
  download(await r.blob(), 'inventaris-jaringan');
}
$('#export').addEventListener('click', () => openForm('Export Excel', [h('p', {}, 'File berisi 4 sheet: Port, Server, VM, dan VLAN. Username dan password tidak ikut. Untuk itu, pakai tombol export di halaman Credential.')], exportInventory, { ok: 'Export Excel' }));

const lockIcon = open => { const s = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }); s.append(svg('path', { d: `M5 11h14v10H5zM8 11V7a4 4 0 0 1 ${open ? '7.700-1.500' : '8 0v4'}M12 15v2` })); return s; };
function vaultRows(tbody) {
  const v = vlt.data, q = vlt.q.trim().toLowerCase();
  const items = v.items.filter(c => !q || [c.title, c.username, c.kind, c.url, c.note, serverById(c.serverId)?.name, serverById(c.serverId)?.ip].some(t => t && t.toLowerCase().includes(q)));
  tbody.replaceChildren(...items.map(c => {
    const s = serverById(c.serverId), on = vlt.shown?.id === c.id;
    const act = fn => e => withUnlock(() => fn(e.target).catch(err => showNote(err.message)));
    return h('tr', {},
      h('td', {}, h('b', {}, c.title), c.kind && h('div.soft.small', {}, c.kind)),
      h('td', {}, s ? h('button.linkish', { type: 'button', onclick: () => detail(s) }, s.name) : '-', s?.ip && h('div.soft.small.num', {}, s.ip)),
      h('td', {}, 'username' in c ? c.username || '-' : h('span.soft', {}, 'Terkunci')),
      h('td', {}, h('span.secret', {}, h('code', {}, on ? vlt.shown.password : '••••••••'),
        on ? h('button.btn.sm', { type: 'button', onclick: () => { vlt.shown = null; render(); } }, 'Sembunyikan') : h('button.btn.sm', { type: 'button', 'aria-label': `Lihat password ${c.title}`, onclick: act(() => reveal(c.id)) }, 'Lihat'),
        h('button.btn.sm', { type: 'button', 'data-copy': c.id, 'aria-label': `Salin password ${c.title}`, onclick: act(b => copySecret(c.id, b)) }, 'Salin'))),
      h('td.wrap', {}, c.url || '', c.note && h('div.soft.small', {}, c.note)),
      h('td', {}, VIS_LABEL[c.visibility]),
      h('td', {}, h('button.btn.sm', { type: 'button', onclick: () => editCredential(c) }, 'Edit')));
  }));
  if (!items.length) tbody.append(h('tr', {}, h('td', { colspan: 7 }, h('span.soft', {}, q ? 'Tidak ada yang cocok.' : v.hidden ? 'Semua credential tersembunyi. Buka kunci untuk melihatnya.' : 'Belum ada credential. Klik "Tambah credential" untuk mulai.'))));
}
function showNote(t) { const n = $('#vnote'); if (n) n.textContent = t; }
function viewVault() {
  const v = vlt.data;
  if (!v) { const m = h('p.empty', { role: 'status' }, 'Memuat…'); loadVault().catch(e => { m.textContent = e.message; }); return [m]; }
  if (!v.ready) {
    const err = h('p.err', { role: 'alert' });
    const form = h('form', { onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      const d = Object.fromEntries(new FormData(form));
      if (d.password !== d.again) { err.textContent = 'Kedua password tidak sama'; return; }
      try { vlt.token = (await vapi('POST', '/setup', { password: d.password })).token; await loadVault(); } catch (x) { err.textContent = x.message; }
    } }, pwField('Master password', 'password', { minlength: 10, autocomplete: 'new-password' }, 'Minimal 10 karakter.'), pwField('Ulangi master password', 'again'),
      h('p.warn', {}, 'Simpan baik-baik. Jika lupa, credential yang tersimpan tidak bisa dibuka lagi oleh siapa pun.'), err, h('div', {}, h('button.btn.main', {}, 'Buat brankas')));
    return [h('div.panel.setup', {}, h('h1', {}, 'Buat brankas credential'), h('p', { style: 'margin-top:8px' }, 'Username dan password server disimpan terenkripsi. Untuk melihatnya, master password ini harus dimasukkan dulu.'), form)];
  }
  const body = h('tbody'); vaultRows(body);
  const search = h('input.search', { type: 'search', placeholder: 'Cari nama, server, username', 'aria-label': 'Cari credential', value: vlt.q, oninput: e => { vlt.q = e.target.value; vaultRows(body); } });
  return [
    h('div.bar', {}, h('h1.big', {}, 'Credential'), search, h('button.btn.end', { type: 'button', onclick: exportCredentials }, 'Export credential'), h('button.btn.main', { type: 'button', onclick: () => editCredential() }, 'Tambah credential')),
    h('div.lockbar' + (v.unlocked ? '.open' : ''), {}, lockIcon(v.unlocked),
      h('div', {}, h('b', {}, v.unlocked ? 'Brankas terbuka' : 'Brankas terkunci'), v.unlocked ? `Terkunci otomatis setelah 5 menit tidak dipakai. Password yang ditampilkan hilang dalam ${SHOW_SECONDS} detik.` : v.hidden ? `${v.hidden} credential tersembunyi. Masukkan master password untuk melihat semuanya.` : 'Masukkan master password untuk melihat username dan password.'),
      v.unlocked ? [h('button.btn', { type: 'button', onclick: changeMaster }, 'Ganti master password'), h('button.btn.main', { type: 'button', onclick: lockVault }, 'Kunci sekarang')] : h('button.btn.main', { type: 'button', onclick: () => withUnlock() }, 'Buka kunci')),
    h('p.err', { id: 'vnote', role: 'alert' }),
    h('div.tablewrap', {}, h('table', {}, h('thead', {}, h('tr', {}, ['Nama', 'Server', 'Username', 'Password', 'Alamat dan catatan', 'Visibility', ''].map(t => h('th', {}, t)))), body)),
  ];
}
function goVault(s) { ui.view = 'vault'; vlt.q = s ? s.name : ''; render(); scrollTo(0, 0); }
