'use strict';
/* ---------- halaman credential ----------
   Kunci sesi hanya disimpan di memori halaman ini: refresh atau tutup tab = terkunci lagi. */
const vlt = { token: '', data: null, shown: null, timer: 0, hide: 0, q: '', only: null, open: null, type: 'all', sort: 'device', desc: false, page: 0 };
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
const GLYPH = { copy: 'M9 9h11v11H9zM5 15H4V4h11v1', eye: 'M2 12s3.500-6 10-6 10 6 10 6-3.500 6-10 6S2 12 2 12zM12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5', hide: 'M4 4l16 16M2 12s3.500-6 10-6 10 6 10 6-3.500 6-10 6S2 12 2 12z', ok: 'M4 12.500l5 5L20 6.500', more: 'M6 9l6 6 6-6' };
const glyph = k => { const s = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }); s.append(svg('path', { d: GLYPH[k] })); return s; };
const iconBtn = (k, label, onclick, extra) => h('button.ib', { type: 'button', title: label, 'aria-label': label, onclick, ...extra }, glyph(k));
function flashCopied(b) {
  if (!b) return;
  b.replaceChildren(glyph('ok')); b.classList.add('ok');
  showNote('', 'Tersalin');
  setTimeout(() => { b.replaceChildren(glyph('copy')); b.classList.remove('ok'); showNote(''); }, 1500);
}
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
const PER_PAGE = 25;
const COLS = [['name', 'Nama'], ['device', 'Server atau VM'], ['access', 'Akses'], ['user', 'Username']];
function keyRows(c, no) {
  const t = targetOf(c), on = vlt.shown?.id === c.id, open = vlt.open === c.id, address = addressOf(c, t);
  const act = fn => e => { const b = e.currentTarget; withUnlock(() => fn(b).catch(err => showNote(err.message))); };
  const toggle = e => { vlt.open = open ? null : c.id; render(); if (e.detail === 0) document.querySelector(`[data-more="${c.id}"]`)?.focus({ preventScroll: true }); };
  const user = 'username' in c ? c.username : null;
  const row = h('tr.key' + (open ? '.open' : ''), { onclick: e => { if (!e.target.closest('button,a,code') && !String(getSelection())) toggle(e); } },
    h('td.no', {}, no),
    h('td', {}, h('b', {}, c.title)),
    h('td', {}, t ? [h('span', {}, t.name), h('small.num', {}, t.ip || 'IP belum diisi')] : h('span.soft', {}, c.serverId ? 'Sudah dihapus' : '-')),
    h('td.lg', {}, c.kind || (c.port ? '' : '-'), c.port && h('small.num', {}, `Port ${c.port}`)),
    h('td.lg', {}, h('div.kv', {}, user === null ? h('span.soft', {}, 'Terkunci') : h('code', {}, user || '-'), user && iconBtn('copy', `Salin username ${c.title}`, e => copyText(user, e.currentTarget)))),
    h('td', {}, h('div.kv', {}, h('code' + (on ? '' : '.mask'), {}, on ? vlt.shown.password : '••••••••'),
      on ? iconBtn('hide', `Sembunyikan password ${c.title}`, () => { vlt.shown = null; render(); }) : iconBtn('eye', `Lihat password ${c.title}`, act(() => reveal(c.id))),
      iconBtn('copy', `Salin password ${c.title}`, act(b => copySecret(c.id, b)), { 'data-copy': c.id }))),
    h('td.r', {}, iconBtn('more', `Detail ${c.title}`, toggle, { 'data-more': c.id, 'aria-expanded': String(open) })));
  if (!open) return [row];
  const item = (k, ...x) => h('div', {}, h('dt', {}, k), h('dd', {}, x));
  const links = t ? portsOf(t.s.id) : [];
  return [row, h('tr.more', {}, h('td'), h('td', { colspan: 6 }, h('div.morebox', {},
    h('dl', {},
      item('Alamat', h('div.kv', {}, h('code', {}, address || '-'), address && iconBtn('copy', `Salin alamat ${c.title}`, e => copyText(address, e.currentTarget)), /^https?:\/\//i.test(address) && h('a', { href: address, target: '_blank', rel: 'noopener noreferrer' }, 'Buka'))),
      h('div.narrow', {}, h('dt', {}, 'Username'), h('dd', {}, h('div.kv', {}, user === null ? 'Terkunci' : h('code', {}, user || '-'), user && iconBtn('copy', `Salin username ${c.title}`, e => copyText(user, e.currentTarget))))),
      t && item('Lokasi', t.v ? t.place : ['Physical server', t.s.location].filter(Boolean).join(', ')),
      t && item('Status', statusEl(t.ip, t.s.sample)),
      links.length > 0 && item(t.v ? `Port switch ${t.s.name}` : 'Port switch', h('div.chips', {}, links.map(l => { const vl = l.sw.ports[l.n].vlan; return h('button', { type: 'button', title: 'Lihat di switch', onclick: () => goPort(l.sw, l.n) }, `${swLabel(l.sw)} port ${l.n}${vl ? `, VLAN ${vl}` : ''}`); }))),
      c.note && item('Catatan', c.note),
      item('Saat terkunci', VIS_LABEL[c.visibility])),
    h('div.moreacts', {}, t && h('button.btn.sm', { type: 'button', onclick: () => { ui.view = 'server'; ui.srvTab = 'pc'; ui.srvQ = ''; ui.focusServer = t.s.id; render(); } }, 'Lihat server'), h('button.btn.sm', { type: 'button', onclick: () => editCredential(c) }, 'Edit credential')))))];
}
function vaultList(box) {
  const v = vlt.data, q = vlt.q.trim().toLowerCase(), only = vlt.only && targetOf(vlt.only);
  const order = new Map(db.servers.flatMap(s => [s.id, ...s.vms.map(m => targetKey(s.id, m.id))]).map((k, i) => [k, i]));
  const place = c => order.get(targetKey(c.serverId, c.vmId)) ?? 1e9;
  const typeOf = t => !t ? 'none' : t.v ? 'vm' : 'pc';
  const scope = v.items.map(c => ({ c, t: targetOf(c) })).filter(({ t }) => !only || (t && t.s.id === only.s.id && (!only.v || t.key === only.key)));
  const found = scope.filter(({ c, t }) => !q || [c.title, c.username, c.kind, c.port, c.url, c.note, t?.name, t?.ip, t?.place].some(x => x && String(x).toLowerCase().includes(q)));
  const n = k => found.filter(x => k === 'all' || typeOf(x.t) === k).length;
  const by = { name: x => x.c.title, access: x => x.c.kind || '~', user: x => x.c.username || '~' }[vlt.sort];
  const list = found.filter(x => vlt.type === 'all' || typeOf(x.t) === vlt.type)
    .sort((a, b) => (vlt.desc ? -1 : 1) * (by ? by(a).localeCompare(by(b), 'id', { numeric: true }) : place(a.c) - place(b.c)) || a.c.title.localeCompare(b.c.title, 'id', { numeric: true }));
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  vlt.page = Math.min(vlt.page, pages - 1);
  const from = vlt.page * PER_PAGE, shown = list.slice(from, from + PER_PAGE);
  const again = () => { const y = scrollY; vlt.repaint(); scrollTo(0, y); };
  const types = h('div.seg', { role: 'group', 'aria-label': 'Tampilkan' }, [['all', 'Semua'], ['pc', 'Physical server'], ['vm', 'VM'], ['none', 'Lainnya']].map(([k, t]) =>
    h('button', { type: 'button', 'aria-pressed': String(vlt.type === k), onclick: () => { vlt.type = k; vlt.page = 0; again(); } }, `${t} (${n(k)})`)));
  const head = COLS.map(([k, t]) => h('th' + (k === 'access' || k === 'user' ? '.lg' : ''), { 'aria-sort': vlt.sort === k ? (vlt.desc ? 'descending' : 'ascending') : null },
    h('button', { type: 'button', title: 'Urutkan', onclick: () => { vlt.desc = vlt.sort === k && !vlt.desc; vlt.sort = k; vlt.page = 0; again(); } }, t, vlt.sort === k && h('i', { 'aria-hidden': 'true' }, vlt.desc ? '▼' : '▲'))));
  const go = d => { vlt.page += d; vlt.open = null; vlt.repaint(); scrollTo(0, 0); };
  const none = q || vlt.type !== 'all' ? 'Tidak ada yang cocok.' : v.hidden ? 'Belum ada yang terlihat. Buka kunci untuk melihat credential yang tersembunyi.' : 'Belum ada credential. Klik "Tambah credential" untuk mulai.';
  box.replaceChildren(h('div.keybar', {}, types, h('span.soft', { role: 'status' }, list.length ? `Nomor ${from + 1} sampai ${from + shown.length} dari ${list.length}` : ''),
    pages > 1 && h('div.pager', {}, h('button.btn.sm', { type: 'button', disabled: vlt.page === 0, onclick: () => go(-1) }, 'Sebelumnya'), h('button.btn.sm', { type: 'button', disabled: vlt.page >= pages - 1, onclick: () => go(1) }, 'Berikutnya'))),
    shown.length ? h('div.tablewrap', {}, h('table.keytable', {}, h('thead', {}, h('tr', {}, h('th.no', {}, 'No.'), head, h('th.pw', {}, 'Password'), h('th.last', { 'aria-label': 'Detail' }))), h('tbody', {}, shown.flatMap((x, i) => keyRows(x.c, from + i + 1))))) : h('p.panel.soft', {}, none));
}
function showNote(t, good = '') { const n = $('#vnote'); if (n) n.textContent = t; const l = $('#vsay'); if (l) l.textContent = good; }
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
  const box = h('div'), only = vlt.only && targetOf(vlt.only), top = only && h('div.srv.onlyhead', {}, machineHead(only));
  const keep = binds.length;
  vlt.repaint = () => { binds.length = keep; vaultList(box); };
  vlt.repaint();
  const search = h('input.search', { type: 'search', placeholder: 'Cari server, VM, IP, atau username', 'aria-label': 'Cari credential', value: vlt.q, oninput: e => { vlt.q = e.target.value; vlt.page = 0; vlt.repaint(); } });
  return [
    h('div.bar', {}, h('h1.big', {}, 'Credential'), only && h('button.btn', { type: 'button', onclick: () => { vlt.only = null; render(); } }, `Hanya ${only.name}. Tampilkan semua`), search, h('button.btn.end', { type: 'button', onclick: exportCredentials }, 'Export credential'), h('button.btn.main', { type: 'button', onclick: () => editCredential(null, only?.key) }, 'Tambah credential')),
    h('div.lockbar' + (v.unlocked ? '.open' : ''), {}, lockIcon(v.unlocked),
      h('div', {}, h('b', {}, v.unlocked ? 'Brankas terbuka' : 'Brankas terkunci'), v.unlocked ? 'Terkunci otomatis setelah 5 menit tidak dipakai.' : v.hidden ? `${v.hidden} credential tersembunyi.` : 'Password bisa dilihat setelah kunci dibuka.'),
      v.unlocked ? [h('button.btn', { type: 'button', onclick: changeMaster }, 'Ganti master password'), h('button.btn.main', { type: 'button', onclick: lockVault }, 'Kunci sekarang')] : h('button.btn.main', { type: 'button', onclick: () => withUnlock() }, 'Buka kunci')),
    h('p.err', { id: 'vnote', role: 'alert' }),
    h('span.vh', { id: 'vsay', role: 'status' }), ...(top ? [top] : []), box,
  ];
}
function goVault(s, vm) { ui.view = 'vault'; vlt.q = ''; vlt.type = 'all'; vlt.page = 0; vlt.open = null; vlt.only = s ? { serverId: s.id, vmId: vm?.id } : null; render(); scrollTo(0, 0); }
