'use strict';
/* ---------- halaman credential ----------
   Kunci sesi hanya disimpan di memori halaman ini: refresh atau tutup tab = terkunci lagi. */
const vlt = { token: '', data: null, shown: null, timer: 0, hide: 0, q: '', only: null };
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
function flashCopied(b) { if (b) { b.textContent = 'Tersalin'; setTimeout(() => { b.textContent = 'Salin'; }, 1500); } }
async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); flashCopied(btn); } catch { showNote('Browser menolak menyalin. Blok teksnya lalu tekan Ctrl+C.'); }
}
async function copySecret(id, btn) {
  const r = await vapi('POST', '/reveal/' + id);
  await navigator.clipboard.writeText(r.password);
  // Kartu bisa sudah digambar ulang setelah membuka kunci, jadi cari tombolnya lagi.
  flashCopied(btn.isConnected ? btn : document.querySelector(`[data-copy="${id}"]`));
}

/* ---------- perangkat yang ditautkan ---------- */
const ACCESS = [['Remote Desktop', 3389], ['SSH', 22], ['Web HTTPS', 443], ['Web HTTP', 80], ['SQL Server', 1433], ['MySQL', 3306], ['PostgreSQL', 5432], ['Oracle', 1521], ['VNC', 5900], ['FTP', 21]];
const targetKey = (serverId, vmId) => vmId ? `${serverId}|${vmId}` : serverId || '';
// Data perangkat selalu dibaca dari halaman server, jadi IP-nya ikut berubah kalau diganti di sana.
function targetOf({ serverId, vmId }) {
  const s = serverById(serverId), v = vmId ? s?.vms.find(x => x.id === vmId) : null;
  if (!s || (vmId && !v)) return null;
  return { s, v, key: targetKey(s.id, v?.id), name: (v || s).name, ip: (v || s).ip, os: (v || s).os, role: (v || s).role, place: v ? `VM di ${s.name}, ${v.app}` : 'Physical server' };
}
function addressOf(c, t) {
  const host = c.url || t?.ip;
  if (!host || host.includes('://')) return host || '';
  const web = { 'Web HTTPS': ['https', 443], 'Web HTTP': ['http', 80] }[c.kind];
  const port = c.port && c.port !== web?.[1] && !host.includes(':') ? ':' + c.port : '';
  return (web ? web[0] + '://' : '') + host + port;
}
function machineHead(t, side) {
  const facts = t && [t.role, t.os, !t.v && t.s.location].filter(Boolean).join(', ');
  const links = t ? portsOf(t.s.id) : [];
  return h('div.chassis', {}, !t ? h('div.kbadge', { 'aria-hidden': 'true' }, lockIcon(false)) : t.v ? h('div.kbadge', { 'aria-hidden': 'true' }, 'VM') : bayArt(),
    h('div.who', {}, h('h3', {}, t ? t.name : 'Tidak terkait server', ' ', t && tag(t.s)),
      t && h('div.ip.num', {}, t.ip || 'IP belum diisi'), h('div.facts1', {}, t ? [t.place, facts].filter(Boolean).join('. ') : 'Tidak ditautkan ke server atau VM.'),
      links.length > 0 && h('div.chips.plugs', {}, t.v && h('span.facts1', {}, `Lewat ${t.s.name}:`), links.map(l => { const vl = l.sw.ports[l.n].vlan; return h('button', { type: 'button', title: 'Lihat di switch', onclick: () => { dlg.close(); goPort(l.sw, l.n); } }, `${swLabel(l.sw)} port ${l.n}${vl ? `, VLAN ${vl}` : ''}`); }))),
    h('div.side', {}, t && statusEl(t.ip, t.s.sample), side));
}
function editCredential(c, preset) {
  withUnlock(() => {
    const cur = c && (vlt.data.items.find(x => x.id === c.id) || c);
    const pw = h('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: !cur });
    const head = h('div.formtop'), start = cur ? (targetOf(cur) ? targetKey(cur.serverId, cur.vmId) : '') : preset || '';
    const target = h('select', { name: 'target' }, h('option', { value: '' }, 'Tidak terkait server'), db.servers.map(s => h('optgroup', { label: s.name },
      h('option', { value: s.id }, `${s.name}, physical server${s.ip ? ` (${s.ip})` : ''}`), s.vms.map(v => h('option', { value: targetKey(s.id, v.id) }, `${v.name}, VM ${v.app}${v.ip ? ` (${v.ip})` : ''}`)))));
    target.value = start;
    const kinds = [['', 'Lainnya'], ...ACCESS.map(([k]) => [k, k])];
    if (cur?.kind && !kinds.some(([k]) => k === cur.kind)) kinds.push([cur.kind, cur.kind]);
    const kind = select('Jenis akses', 'kind', cur?.kind || '', kinds), port = field('Port', 'port', cur?.port, { type: 'number', min: 1, max: 65535, placeholder: '3389' });
    const url = field('Alamat khusus', 'url', cur?.url, { placeholder: 'Contoh: https://portal.kantor' }), hint = h('small'), portIn = port.querySelector('input'), kindIn = kind.querySelector('select');
    url.append(hint);
    const pick = () => { const [serverId, vmId] = target.value.split('|'); return { serverId, vmId }; };
    const preview = () => {
      const t = targetOf(pick());
      head.replaceChildren(machineHead(t));
      const a = addressOf({ url: url.querySelector('input').value.trim(), kind: kindIn.value, port: +portIn.value || null }, t);
      hint.textContent = a ? `Dibuka lewat ${a}` : 'Kosongkan untuk memakai IP server atau VM.';
    };
    kindIn.addEventListener('change', () => { portIn.value = ACCESS.find(([k]) => k === kindIn.value)?.[1] ?? ''; });
    openForm(h('h2', {}, cur ? `Edit ${cur.title}` : 'Tambah credential'), [
      h('label.f', {}, 'Untuk server atau VM', target), head,
      cur?.serverId && !targetOf(cur) && h('p.warn', {}, 'Server atau VM yang dulu ditautkan sudah dihapus. Pilih penggantinya kalau ada.'),
      h('div.two', {}, kind, port),
      field('Nama', 'title', cur?.title, { required: true, placeholder: 'Contoh: Administrator' }),
      h('div.two', {}, field('Username', 'username', cur?.username), h('label.f', {}, 'Password', pw, cur && h('small', {}, 'Kosongkan jika tidak diganti.'))),
      h('label.check', {}, h('input', { type: 'checkbox', onchange: e => { pw.type = e.target.checked ? 'text' : 'password'; } }), 'Tampilkan password yang diketik'),
      url, field('Catatan', 'note', cur?.note),
      select('Visibility saat brankas terkunci', 'visibility', cur?.visibility || 'locked', [['open', 'Terbuka: semua terlihat kecuali password dan catatan'], ['locked', 'Terkunci: username dan alamat khusus disembunyikan'], ['hidden', 'Tersembunyi: tidak muncul sama sekali']]),
      h('p.soft.small', {}, 'Password selalu butuh master password, apa pun visibility-nya.'),
    ], async ({ target: _, ...d }) => { await vapi(cur ? 'PUT' : 'POST', '/items' + (cur ? '/' + cur.id : ''), { ...d, ...pick() }); await loadVault(); },
    { ok: cur ? 'Simpan' : 'Tambah credential', del: cur && (() => openForm(`Hapus ${cur.title}?`, [h('p', {}, 'Username dan password ini dihapus permanen dan tidak bisa dikembalikan.')], async () => { await vapi('DELETE', '/items/' + cur.id); await loadVault(); }, { ok: 'Hapus credential' })) });
    dlg.querySelector('form').addEventListener('input', preview);
    kindIn.addEventListener('change', preview);
    preview();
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
function keyRow(c, t) {
  const on = vlt.shown?.id === c.id, address = addressOf(c, t);
  const act = fn => e => { const b = e.currentTarget; withUnlock(() => fn(b).catch(err => showNote(err.message))); };
  const btn = (text, label, onclick, extra) => h('button.btn.sm', { type: 'button', 'aria-label': `${label} ${c.title}`, onclick, ...extra }, text);
  const cell = (label, value, ...acts) => h('div.kcell', {}, h('small', {}, label), h('div.kval', {}, value, acts));
  return h('div.krow', {},
    h('div.kname', {}, h('b', {}, c.title), h('small', {}, [c.kind, c.port && `port ${c.port}`].filter(Boolean).join(', ')), c.note && h('small', {}, c.note), c.serverId && !t && h('small', {}, 'Server atau VM-nya sudah dihapus')),
    cell('Username', 'username' in c ? h('code', {}, c.username || '-') : h('span.soft', {}, 'Terkunci'), c.username && btn('Salin', 'Salin username', e => copyText(c.username, e.currentTarget))),
    cell('Password', h('code', {}, on ? vlt.shown.password : '••••••••'),
      on ? btn('Sembunyikan', 'Sembunyikan password', () => { vlt.shown = null; render(); }) : btn('Lihat', 'Lihat password', act(() => reveal(c.id))),
      btn('Salin', 'Salin password', act(b => copySecret(c.id, b)), { 'data-copy': c.id })),
    cell('Alamat', address ? h('code', {}, address) : h('span.soft', {}, t ? 'IP belum diisi' : '-'),
      /^https?:\/\//i.test(address) && h('a.btn.sm', { href: address, target: '_blank', rel: 'noopener noreferrer' }, 'Buka'), address && btn('Salin', 'Salin alamat', e => copyText(address, e.currentTarget))),
    h('div.kend', {}, h('small', { title: 'Visibility saat brankas terkunci' }, VIS_LABEL[c.visibility]), btn('Edit', 'Edit', () => editCredential(c))));
}
function vaultCards(box) {
  const v = vlt.data, q = vlt.q.trim().toLowerCase(), only = vlt.only && targetOf(vlt.only);
  const has = (...a) => a.some(x => x && String(x).toLowerCase().includes(q));
  const groups = new Map(), all = db.servers.flatMap(s => [targetOf({ serverId: s.id }), ...s.vms.map(m => targetOf({ serverId: s.id, vmId: m.id }))]);
  for (const t of all) if (!only || t.key === only.key || (!only.v && t.s.id === only.s.id)) groups.set(t.key, { t, items: [] });
  if (!only) groups.set('', { t: null, items: [] });
  for (const c of v.items) { const t = targetOf(c); groups.get(t ? t.key : '')?.items.push(c); }
  const cards = [...groups.values()].map(({ t, items }) => {
    const mine = q && !(t && has(t.name, t.ip, t.place, t.role, t.os)) ? items.filter(c => has(c.title, c.username, c.kind, c.port, c.url, c.note)) : items;
    if (!mine.length && !(only && t.key === only.key)) return null;
    return h('article.srv.kcard', {}, machineHead(t, h('div.sacts', {},
      t && h('button', { type: 'button', onclick: () => { ui.view = 'server'; ui.srvTab = 'pc'; ui.srvQ = ''; ui.focusServer = t.s.id; render(); } }, 'Lihat server'),
      h('button', { type: 'button', 'aria-label': `Tambah credential ${t ? `untuk ${t.name}` : ''}`, onclick: () => editCredential(null, t?.key) }, '+ Tambah'))),
      h('div.keys', {}, mine.length ? mine.map(c => keyRow(c, t)) : h('p.soft', {}, q ? 'Tidak ada yang cocok.' : 'Belum ada credential yang terlihat di sini. Klik "+ Tambah" untuk mengisi.')));
  }).filter(Boolean);
  box.replaceChildren(...(cards.length ? cards : [h('p.panel.soft', {}, q ? 'Tidak ada yang cocok.' : v.hidden ? 'Semua credential tersembunyi. Buka kunci untuk melihatnya.' : 'Belum ada credential. Klik "Tambah credential", lalu pilih server atau VM-nya.')]));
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
  const box = h('div.kcards'), only = vlt.only && targetOf(vlt.only);
  const keep = binds.length, paint = () => { binds.length = keep; vaultCards(box); };
  paint();
  const search = h('input.search', { type: 'search', placeholder: 'Cari server, VM, IP, atau username', 'aria-label': 'Cari credential', value: vlt.q, oninput: e => { vlt.q = e.target.value; paint(); } });
  return [
    h('div.bar', {}, h('h1.big', {}, 'Credential'), only && h('button.btn', { type: 'button', onclick: () => { vlt.only = null; render(); } }, `Hanya ${only.name}. Tampilkan semua`), search, h('button.btn.end', { type: 'button', onclick: exportCredentials }, 'Export credential'), h('button.btn.main', { type: 'button', onclick: () => editCredential(null, only?.key) }, 'Tambah credential')),
    h('div.lockbar' + (v.unlocked ? '.open' : ''), {}, lockIcon(v.unlocked),
      h('div', {}, h('b', {}, v.unlocked ? 'Brankas terbuka' : 'Brankas terkunci'), v.unlocked ? `Terkunci otomatis setelah 5 menit tidak dipakai. Password yang ditampilkan hilang dalam ${SHOW_SECONDS} detik.` : v.hidden ? `${v.hidden} credential tersembunyi. Masukkan master password untuk melihat semuanya.` : 'Masukkan master password untuk melihat username dan password.'),
      v.unlocked ? [h('button.btn', { type: 'button', onclick: changeMaster }, 'Ganti master password'), h('button.btn.main', { type: 'button', onclick: lockVault }, 'Kunci sekarang')] : h('button.btn.main', { type: 'button', onclick: () => withUnlock() }, 'Buka kunci')),
    h('p.err', { id: 'vnote', role: 'alert' }),
    box,
  ];
}
function goVault(s, vm) { ui.view = 'vault'; vlt.q = ''; vlt.only = s ? { serverId: s.id, vmId: vm?.id } : null; render(); scrollTo(0, 0); }
