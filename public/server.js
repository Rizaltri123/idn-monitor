'use strict';
/* ---------- halaman server fisik dan VM ---------- */
const OS_HINT = ['Windows Server 2022', 'Windows Server 2019', 'Windows Server 2016', 'Ubuntu Server', 'Debian', 'VMware ESXi', 'Proxmox VE', 'Hyper-V'];
const allMachines = () => db.servers.flatMap(s => [s, ...s.vms]);
// Isian teks dengan saran dari data yang sudah pernah diisi.
function hinted(label, name, value, extra, hints) {
  const list = [...new Set([...allMachines().map(x => x[name]), ...(hints || [])].filter(Boolean))];
  const f = field(label, name, value, { ...extra, list: 'hint-' + name });
  f.append(h('datalist', { id: 'hint-' + name }, list.map(v => h('option', { value: v }))));
  return f;
}
// Isian IP dengan tombol IP kosong; subnet tempat server ini berada didahulukan.
function ipField(value, near) {
  const f = field('IP address', 'ip', value, { placeholder: '192.168.70.25' }), input = f.querySelector('input');
  const look = ipLookup(), home = isIp(near) ? ipNum(near) : -1;
  const inside = x => x.net <= home && home <= x.last;
  const picks = subnets().filter(x => !x.v.sample || inside(x)).sort((a, b) => inside(b) - inside(a)).slice(0, 3).map(x => [x, nextFree(x, look)]).filter(x => x[1]);
  return h('div.ipf', {}, f, picks.length > 0 && h('div.picks', {}, h('span.soft', {}, 'IP kosong:'), picks.map(([x, ip]) =>
    h('button', { type: 'button', title: `VLAN ${x.v.id} ${x.v.name}`.trim(), onclick: () => { input.value = ip; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); } }, ip))));
}
const bayArt = () => h('div.bays', { 'aria-hidden': 'true' }, Array.from({ length: 8 }, () => h('i')));

/* ---------- kotak VM ---------- */
const slotEl = (id, i) => document.querySelector(`[data-vm="${CSS.escape(id)}:${i}"]`);
async function switchVm(id, i) {
  if (pop?.vm === `${id}:${i}`) return closePort();
  if (pop?.dirty && !await pop.save()) return;
  const s = serverById(id);
  if (s) openVm(s, i);
}
function openVm(s, i) {
  closePort(); closeMenu(); hideTip();
  const v = s.vms[i], blank = !v, key = `${s.id}:${blank ? 'new' : i}`, anchor = slotEl(s.id, blank ? 'new' : i);
  if (!anchor) return;
  const err = h('p.err', { role: 'alert' });
  const form = h('form', {},
    h('div.pophead', {}, h('div', {}, h('b', {}, blank ? 'Tambah VM' : v.name), h('span.soft', {}, `Di ${s.name}`)), h('button.x', { type: 'button', 'aria-label': 'Tutup', onclick: () => closePort(true) }, '×')),
    !blank && h('div.popinfo.row', {}, statusEl(v.ip, s.sample), !s.sample && v.ip && h('button.linkish', { type: 'button', onclick: () => { closePort(); detail(s, v.ip); } }, 'Riwayat')),
    s.sample && h('p.warn', {}, 'Ini server contoh. Setelah disimpan, server ini dianggap asli.'),
    field('Nama VM', 'name', v?.name, { required: true, placeholder: 'VM-FILE' }), ipField(v?.ip, s.ip),
    hinted('Sistem', 'os', v?.os, { placeholder: 'Windows Server 2022' }, OS_HINT), hinted('Fungsi', 'role', v?.role, { placeholder: 'File server' }), err,
    h('div.popacts', {}, h('button.btn.main', {}, blank ? 'Tambah' : 'Simpan'),
      blank ? h('button.btn', { type: 'button', onclick: () => submit(true) }, 'Tambah dan lanjut') : h('button.btn.danger', { type: 'button', onclick: () => { closePort(); deleteVm(s.id, v); } }, 'Hapus')));
  const me = pop = { el: h('div.pop', { role: 'dialog', 'aria-label': blank ? `Tambah VM di ${s.name}` : v.name }, form), vm: key, view: 'server', dirty: false, back: () => slotEl(s.id, blank ? 'new' : i)?.focus() };
  me.save = async () => {
    if (!form.reportValidity()) return false;
    const d = Object.fromEntries(new FormData(form));
    try { await saveVms(s.id, vms => { if (blank) vms.push(d); else vms[findVm(vms, v)] = d; }); me.dirty = false; return true; }
    catch (e) { err.textContent = e.message; return false; }
  };
  const submit = async more => {
    if (!await me.save() || pop !== me) return;
    closePort(true);
    if (more) setTimeout(() => { const now = serverById(s.id); if (now && !pop && ui.view === 'server') openVm(now, 'new'); }, 200);
  };
  form.addEventListener('input', () => { me.dirty = true; });
  form.addEventListener('submit', e => { e.preventDefault(); submit(); });
  me.el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closePort(true); } });
  placePop(me.el, anchor);
  anchor.classList.add('sel');
  if (blank) form.elements.name.focus({ preventScroll: true });
}
// VM dicari ulang dari data terbaru, karena pengguna lain bisa saja mengubahnya lebih dulu.
function findVm(vms, v) {
  const i = vms.findIndex(x => x.name === v.name && x.ip === v.ip);
  if (i < 0) throw new Error('VM ini sudah diubah pengguna lain. Tutup lalu buka lagi.');
  return i;
}
function saveVms(id, change) {
  const s = serverById(id);
  if (!s) throw new Error('Server ini sudah dihapus.');
  const vms = s.vms.map(v => ({ ...v })); change(vms);
  return api('PUT', 'servers/' + id, { ...s, vms });
}
function deleteVm(id, v) {
  openForm(`Hapus ${v.name}?`, [h('p', {}, 'VM ini dihapus dari daftar aplikasi. VM aslinya di server tidak tersentuh.')], () => saveVms(id, vms => vms.splice(findVm(vms, v), 1)), { ok: 'Hapus VM' });
}

/* ---------- form server ---------- */
function editServer(s) {
  const name = h('h2', {}, s?.name || 'Server baru'), ip = h('div.ip.num', {}, s?.ip || 'IP belum diisi');
  const head = h('div.chassis.formhead', {}, bayArt(), h('div.who', {}, name, ip));
  const svc = field('Port layanan yang dicek', 'services', s?.services.join(', '), { placeholder: '443, 3389' }, 'Aplikasi mengecek apakah port ini terbuka saat ping menyala.');
  openForm(head, [
    s?.sample && h('p.warn', {}, 'Ini data contoh. Setelah disimpan, server ini dianggap asli dan ikut di-ping.'),
    h('div.two', {}, field('Nama server', 'name', s?.name, { required: true, placeholder: 'SRV-01' }), ipField(s?.ip, s?.ip)),
    h('div.two', {}, hinted('Sistem', 'os', s?.os, { placeholder: 'VMware ESXi' }, OS_HINT), hinted('Fungsi', 'role', s?.role, { placeholder: 'Host virtualisasi' })),
    h('div.two', {}, hinted('Lokasi', 'location', s?.location, { placeholder: 'Rack A' }), svc),
    !s && h('p.soft.small', {}, 'VM ditambahkan setelah server disimpan, lewat slot kosong di gambar servernya.'),
  ], async d => {
    await api(s ? 'PUT' : 'POST', 'servers' + (s ? '/' + s.id : ''), { ...d, vms: s ? serverById(s.id)?.vms || s.vms : [] });
    if (!s) { ui.view = 'server'; ui.srvQ = ''; setTimeout(() => { ui.focusServer = db.servers.at(-1)?.id; render(); }, 200); }
  }, { ok: s ? 'Simpan' : 'Tambah server',
    del: s && (() => openForm(`Hapus ${s.name}?`, [h('p', {}, `Server ini dan ${s.vms.length} VM di dalamnya akan dihapus dari aplikasi. Port yang mengarah ke sini menjadi kosong tujuannya.`)], () => api('DELETE', 'servers/' + s.id), { ok: 'Hapus server' })) });
  const form = dlg.querySelector('form');
  form.addEventListener('input', () => { name.textContent = form.elements.name.value.trim() || 'Server baru'; ip.textContent = form.elements.ip.value.trim() || 'IP belum diisi'; });
  if (!s) form.elements.name.focus();
}

/* ---------- gambar server ---------- */
function vmSlot(s, v, i) {
  const b = h('button.slot', { type: 'button', 'data-vm': `${s.id}:${i}`, 'aria-haspopup': 'dialog', onclick: () => switchVm(s.id, i),
    oncontextmenu: e => { if (pop?.dirty) return e.preventDefault(); closePort(); openMenu(e, v.name, [['Ubah VM', () => openVm(s, i)], !s.sample && v.ip && ['Riwayat', () => detail(s, v.ip)], ['Hapus VM', () => deleteVm(s.id, v), 'danger']]); } },
    h('b', {}, v.name), h('span.num', {}, v.ip || 'IP belum diisi'), h('small', {}, [v.role, v.os].filter(Boolean).join(', ')));
  if (pop?.vm === `${s.id}:${i}`) b.classList.add('sel');
  bind(() => { const st = statusOf(v.ip, s.sample); b.classList.toggle('up', st.c === 'up'); b.classList.toggle('down', st.c === 'down'); b.title = st.t; });
  return b;
}
function serverCard(s, q) {
  const hit = x => [x.name, x.ip, x.role, x.os, x.location].some(t => t && t.toLowerCase().includes(q));
  const own = !q || hit(s), vms = s.vms.map((v, i) => [v, i]).filter(([v]) => own || hit(v));
  if (!own && !vms.length) return null;
  const links = portsOf(s.id), svc = h('span.svc');
  if (s.services.length) bind(() => {
    svc.replaceChildren(...s.services.map(p => { const ok = s.sample ? null : live.hosts[s.ip]?.services?.[p]; return h('span.st' + (ok === true ? '.up' : ok === false ? '.down' : ''), {}, `Port ${p}${ok === true ? ' terbuka' : ok === false ? ' tertutup' : ''}`); }));
  });
  const facts = [s.role, s.os, s.location].filter(Boolean).join(', ');
  const act = (t, fn) => h('button', { type: 'button', onclick: fn }, t);
  return h('article.srv', { 'data-server': s.id },
    h('div.chassis', { oncontextmenu: e => serverMenu(e, s) }, bayArt(),
      h('div.who', {}, h('h3', {}, s.name, ' ', tag(s)), h('div.ip.num', {}, s.ip || 'IP belum diisi'), facts && h('div.facts1', {}, facts)),
      h('div.side', {}, statusEl(s.ip, s.sample), h('div.sacts', {}, !s.sample && s.ip && act('Riwayat', () => detail(s)), act('Credential', () => goVault(s)), act('Edit', () => editServer(s))))),
    h('div.slots', {}, vms.map(([v, i]) => vmSlot(s, v, i)),
      !q && h('button.slot.new' + (pop?.vm === `${s.id}:new` ? '.sel' : ''), { type: 'button', 'data-vm': `${s.id}:new`, 'aria-haspopup': 'dialog', onclick: () => switchVm(s.id, 'new') }, h('span', { 'aria-hidden': 'true' }, '+'), 'Tambah VM')),
    (links.length > 0 || s.services.length > 0) && h('div.srvfoot', {}, links.length > 0 && h('div.chips', {}, links.map(l => h('button', { type: 'button', title: 'Lihat di switch', onclick: () => goPort(l.sw, l.n) }, `${swLabel(l.sw)} port ${l.n}`))), s.services.length > 0 && svc));
}
function viewServer() {
  const vmCount = db.servers.reduce((n, s) => n + s.vms.length, 0), state = h('span.soft');
  bind(() => {
    const st = db.servers.filter(s => !s.sample).flatMap(s => [s, ...s.vms]).filter(x => x.ip).map(x => statusOf(x.ip).c), down = st.filter(c => c === 'down').length;
    state.textContent = `${db.servers.length} server, ${vmCount} VM` + (live.interval === 0 ? '. Ping dimatikan.' : `. ${st.filter(c => c === 'up').length} hidup${down ? `, ${down} mati` : ''}.`);
  });
  const box = h('div.cards');
  const search = h('input.search', { type: 'search', placeholder: 'Cari server, VM, atau IP', 'aria-label': 'Cari server atau VM', value: ui.srvQ });
  const keep = binds.length;
  const paint = () => {
    binds.length = keep; // hasil gambar sebelumnya tidak perlu diperbarui lagi
    const list = db.servers.map(s => serverCard(s, ui.srvQ.trim().toLowerCase())).filter(Boolean);
    box.replaceChildren(...(list.length ? list : [h('p.empty', {}, db.servers.length ? `Tidak ada yang cocok dengan "${ui.srvQ.trim()}".` : 'Belum ada server. Klik "Tambah server" untuk mulai.')]));
  };
  search.addEventListener('input', () => { closePort(); ui.srvQ = search.value; paint(); });
  paint();
  queueMicrotask(() => { if (pop?.vm && !document.querySelector(`[data-vm="${CSS.escape(pop.vm)}"]`)) closePort(); });
  if (ui.focusServer) { const id = ui.focusServer; ui.focusServer = null; queueMicrotask(() => { const c = [...document.querySelectorAll('.srv')].find(x => x.dataset.server === id); c?.scrollIntoView({ block: 'center' }); c?.classList.add('flash'); setTimeout(() => c?.classList.remove('flash'), 2000); }); }
  return [h('div.bar', {}, h('h1.big', {}, 'Server dan VM'), state, h('span.end'), search, h('button.btn.main', { type: 'button', onclick: () => editServer() }, 'Tambah server')), box];
}
