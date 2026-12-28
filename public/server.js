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

const VM_APPS = ['Hyper-V', 'VMware Workstation', 'VMware ESXi', 'Proxmox VE', 'VirtualBox', 'KVM'];
const isVmApp = n => VM_APPS.some(a => a.toLowerCase() === n.trim().toLowerCase());

/* ---------- kotak VM ---------- */
// i: urutan VM di server, atau "new:<urutan aplikasi>" untuk slot kosong.
const slotEl = (id, i) => document.querySelector(`[data-vm="${CSS.escape(id)}:${i}"]`);
async function switchVm(id, i) {
  if (pop?.vm === `${id}:${i}`) return closePort();
  if (pop?.dirty && !await pop.save()) return;
  const s = serverById(id);
  if (s) openVm(s, i);
}
function openVm(s, i) {
  closePort(); closeMenu(); hideTip();
  const v = s.vms[i], blank = !v, key = `${s.id}:${i}`, anchor = slotEl(s.id, i), app = v?.app || s.apps[+String(i).slice(4)]?.name, hosts = s.apps.filter(a => a.vm);
  if (!anchor) return;
  const err = h('p.err', { role: 'alert' });
  const form = h('form', {},
    h('div.pophead', {}, h('div', {}, h('b', {}, blank ? 'Tambah VM' : v.name), h('span.soft', {}, `${app} di ${s.name}`)), h('button.x', { type: 'button', 'aria-label': 'Tutup', onclick: () => closePort(true) }, '×')),
    !blank && h('div.popinfo.row', {}, statusEl(v.ip, s.sample), h('button.linkish', { type: 'button', onclick: () => { closePort(); goVault(s, v); } }, 'Credential'), !s.sample && v.ip && h('button.linkish', { type: 'button', onclick: () => { closePort(); detail(s, v.ip); } }, 'Riwayat')),
    s.sample && h('p.warn', {}, 'Ini server contoh. Setelah disimpan, server ini dianggap asli.'),
    field('Nama VM', 'name', v?.name, { required: true, placeholder: 'VM-FILE' }), ipField(v?.ip, s.ip),
    hinted('Sistem', 'os', v?.os, { placeholder: 'Windows Server 2022' }, OS_HINT), hinted('Fungsi', 'role', v?.role, { placeholder: 'File server' }),
    !blank && hosts.length > 1 && select('Dijalankan di', 'app', app, hosts.map(a => [a.name, a.name])), err,
    h('div.popacts', {}, h('button.btn.main', {}, blank ? 'Tambah' : 'Simpan'),
      blank ? h('button.btn', { type: 'button', onclick: () => submit(true) }, 'Tambah dan lanjut') : h('button.btn.danger', { type: 'button', onclick: () => { closePort(); deleteVm(s.id, v); } }, 'Hapus')));
  const me = pop = { el: h('div.pop', { role: 'dialog', 'aria-label': blank ? `Tambah VM di ${s.name}` : v.name }, form), vm: key, view: 'server', dirty: false, back: () => slotEl(s.id, i)?.focus() };
  me.save = async () => {
    if (!form.reportValidity()) return false;
    const d = { app, ...Object.fromEntries(new FormData(form)) };
    try { await saveVms(s.id, vms => { if (blank) vms.push(d); else vms[findVm(vms, v)] = { ...d, id: v.id }; }); me.dirty = false; return true; }
    catch (e) { err.textContent = e.message; return false; }
  };
  const submit = async more => {
    if (!await me.save() || pop !== me) return;
    closePort(true);
    if (more) setTimeout(() => { const now = serverById(s.id); if (now && !pop && ui.view === 'server') openVm(now, i); }, 200);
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
  const i = vms.findIndex(x => x.id === v.id && x.name === v.name && x.ip === v.ip);
  if (i < 0) throw new Error('VM ini sudah diubah pengguna lain. Tutup lalu buka lagi.');
  return i;
}
function saveServer(id, change) {
  const s = serverById(id);
  if (!s) throw new Error('Server ini sudah dihapus.');
  const copy = structuredClone(s); change(copy);
  return api('PUT', 'servers/' + id, copy);
}
const saveVms = (id, change) => saveServer(id, s => change(s.vms));
function deleteVm(id, v) {
  openForm(`Hapus ${v.name}?`, [h('p', {}, 'VM ini dihapus dari daftar aplikasi. VM aslinya di server tidak tersentuh.')], () => saveVms(id, vms => vms.splice(findVm(vms, v), 1)), { ok: 'Hapus VM' });
}

// Tambah VM dari daftar VM: pilih dulu dijalankan di mana.
function addVm() {
  const hosts = db.servers.flatMap(s => s.apps.filter(a => a.vm).map(a => [`${s.id}|${a.name}`, `${s.name}, ${a.name}`]));
  if (!hosts.length) return openForm('Belum ada tempat untuk VM', [h('p', {}, 'Tambahkan dulu aplikasi virtualisasi seperti Hyper-V atau VMware Workstation di salah satu physical server.')], () => { ui.srvTab = 'pc'; setTimeout(render, 0); }, { ok: 'Ke physical server' });
  openForm('Tambah VM', [select('Dijalankan di', 'host', hosts[0][0], hosts), h('div.two', {}, field('Nama VM', 'name', '', { required: true, placeholder: 'VM-FILE' }), ipField('', '')),
    h('div.two', {}, hinted('Sistem', 'os', '', { placeholder: 'Windows Server 2022' }, OS_HINT), hinted('Fungsi', 'role', '', { placeholder: 'File server' }))],
  ({ host, ...d }) => { const i = host.indexOf('|'); return saveVms(host.slice(0, i), vms => vms.push({ ...d, app: host.slice(i + 1) })); }, { ok: 'Tambah VM' });
}

/* ---------- aplikasi di server ---------- */
function openApp(s, anchor) {
  const again = pop?.app === s.id;
  if (pop?.dirty && !again) return; // ada isian VM yang belum disimpan
  closePort(); if (again) return;
  closeMenu(); hideTip();
  const err = h('p.err', { role: 'alert' }), have = s.apps.map(a => a.name.toLowerCase());
  const add = async (name, vm) => { try { await saveServer(s.id, x => x.apps.push({ name, vm })); if (pop === me) closePort(true); } catch (e) { err.textContent = e.message; } };
  const other = h('input', { name: 'other', autocomplete: 'off', placeholder: 'SQL Server', 'aria-label': 'Nama aplikasi lain' });
  const form = h('form', { onsubmit: e => { e.preventDefault(); const n = other.value.trim(); if (n) add(n, isVmApp(n)); else err.textContent = 'Isi nama aplikasinya dulu.'; } },
    h('div.pophead', {}, h('div', {}, h('b', {}, 'Tambah aplikasi'), h('span.soft', {}, `Di ${s.name}`)), h('button.x', { type: 'button', 'aria-label': 'Tutup', onclick: () => closePort(true) }, '×')),
    s.sample && h('p.warn', {}, 'Ini server contoh. Setelah disimpan, server ini dianggap asli.'),
    h('div.f', {}, 'Untuk menjalankan VM', h('div.appgrid', {}, VM_APPS.map(a => h('button', { type: 'button', disabled: have.includes(a.toLowerCase()), onclick: () => add(a, true) }, a)))),
    h('div.f', {}, 'Aplikasi lain', h('div.popacts', {}, other, h('button.btn', {}, 'Tambah'))), err);
  const me = pop = { el: h('div.pop', { role: 'dialog', 'aria-label': `Tambah aplikasi di ${s.name}` }, form), app: s.id, view: 'server', dirty: false, back: () => document.querySelector(`[data-app="${CSS.escape(s.id)}"]`)?.focus() };
  me.el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closePort(true); } });
  placePop(me.el, anchor);
  anchor.classList.add('sel');
  form.querySelector('.appgrid button:not(:disabled)')?.focus({ preventScroll: true });
}
function appMenu(e, s, a) {
  const n = s.vms.filter(v => v.app === a.name).length;
  const find = x => { const y = x.apps.find(z => z.name === a.name); if (!y) throw new Error('Aplikasi ini sudah diubah pengguna lain.'); return y; };
  closePort();
  openMenu(e, a.name, [
    ['Ganti nama', () => openForm(`Ganti nama ${a.name}`, [field('Nama aplikasi', 'name', a.name, { required: true })], d => saveServer(s.id, x => { find(x).name = d.name.trim(); x.vms.forEach(v => { if (v.app === a.name) v.app = d.name.trim(); }); }))],
    ['Hapus aplikasi', () => openForm(`Hapus ${a.name} dari ${s.name}?`, [h('p', {}, n ? `${n} VM di dalamnya ikut dihapus dari daftar aplikasi ini. VM aslinya tidak tersentuh.` : 'Aplikasi ini dihapus dari daftar server.')], () => saveServer(s.id, x => { const y = find(x); x.apps = x.apps.filter(z => z !== y); x.vms = x.vms.filter(v => v.app !== a.name); }), { ok: 'Hapus aplikasi' }), 'danger'],
  ]);
}

/* ---------- form server ---------- */
function editServer(s) {
  const name = h('h2', {}, s?.name || 'Physical server baru'), ip = h('div.ip.num', {}, s?.ip || 'IP belum diisi');
  const head = h('div.chassis.formhead', {}, bayArt(), h('div.who', {}, name, ip));
  const svc = field('Port layanan yang dicek', 'services', s?.services.join(', '), { placeholder: '443, 3389' }, 'Aplikasi mengecek apakah port ini terbuka saat ping menyala.');
  openForm(head, [
    s?.sample && h('p.warn', {}, 'Ini data contoh. Setelah disimpan, server ini dianggap asli dan ikut di-ping.'),
    h('div.two', {}, field('Nama physical server', 'name', s?.name, { required: true, placeholder: 'SRV-01' }), ipField(s?.ip, s?.ip)),
    h('div.two', {}, hinted('Sistem', 'os', s?.os, { placeholder: 'Windows Server 2022' }, OS_HINT), hinted('Fungsi', 'role', s?.role, { placeholder: 'File server' })),
    h('div.two', {}, hinted('Lokasi', 'location', s?.location, { placeholder: 'Rack A' }), svc),
    !s && select('Aplikasi virtualisasi', 'app', '', [['', 'Tidak ada, server biasa'], ...VM_APPS.map(a => [a, a])]),
  ], async ({ app, ...d }) => {
    const now = s && (serverById(s.id) || s);
    await api(s ? 'PUT' : 'POST', 'servers' + (s ? '/' + s.id : ''), { ...d, apps: now ? now.apps : app ? [{ name: app, vm: true }] : [], vms: now ? now.vms : [] });
    if (!s) { ui.view = 'server'; ui.srvQ = ''; ui.srvTab = 'pc'; setTimeout(() => { ui.focusServer = db.servers.at(-1)?.id; render(); }, 200); }
  }, { ok: s ? 'Simpan' : 'Tambah server',
    del: s && (() => openForm(`Hapus ${s.name}?`, [h('p', {}, `Server ini dan ${s.vms.length} VM di dalamnya akan dihapus dari aplikasi. Port yang mengarah ke sini menjadi kosong tujuannya.`)], () => api('DELETE', 'servers/' + s.id), { ok: 'Hapus server' })) });
  const form = dlg.querySelector('form');
  form.addEventListener('input', () => { name.textContent = form.elements.name.value.trim() || 'Physical server baru'; ip.textContent = form.elements.ip.value.trim() || 'IP belum diisi'; });
  if (!s) form.elements.name.focus();
}

/* ---------- gambar server ---------- */
function vmSlot(s, v, i, far) {
  const b = h('button.slot', { type: 'button', 'data-vm': `${s.id}:${i}`, 'aria-haspopup': 'dialog', onclick: () => switchVm(s.id, i),
    oncontextmenu: e => { if (pop?.dirty) return e.preventDefault(); closePort(); openMenu(e, v.name, [['Ubah VM', () => openVm(s, i)], ['Credential', () => goVault(s, v)], !s.sample && v.ip && ['Riwayat', () => detail(s, v.ip)], ['Hapus VM', () => deleteVm(s.id, v), 'danger']]); } },
    h('b', {}, v.name), h('span.num', {}, v.ip || 'IP belum diisi'), h('small', {}, [v.role, v.os].filter(Boolean).join(', ')), far && h('small.at', {}, `${s.name}, ${v.app}`));
  if (pop?.vm === `${s.id}:${i}`) b.classList.add('sel');
  bind(() => { const st = statusOf(v.ip, s.sample); b.classList.toggle('up', st.c === 'up'); b.classList.toggle('down', st.c === 'down'); b.title = st.t; });
  return b;
}
function serverCard(s, q) {
  const hit = x => [x.name, x.ip, x.role, x.os, x.location, ...(x.apps || []).map(a => a.name), x.app].some(t => t && t.toLowerCase().includes(q));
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
    s.apps.filter(a => a.vm).map(a => {
      const mine = vms.filter(([v]) => v.app === a.name), all = s.vms.filter(v => v.app === a.name).length, slot = `new:${s.apps.indexOf(a)}`;
      if (q && !mine.length && !own) return null;
      return h('section.hyper', {}, h('div.hyphead', {}, h('b', {}, a.name), h('span', {}, `${all} VM`), h('button', { type: 'button', 'aria-label': `Menu ${a.name}`, title: 'Ganti nama atau hapus', onclick: e => appMenu(e, s, a) }, '⋯')),
        h('div.slots', {}, mine.map(([v, i]) => vmSlot(s, v, i)),
          !q && h('button.slot.new' + (pop?.vm === `${s.id}:${slot}` ? '.sel' : ''), { type: 'button', 'data-vm': `${s.id}:${slot}`, 'aria-haspopup': 'dialog', onclick: () => switchVm(s.id, slot) }, h('span', { 'aria-hidden': 'true' }, '+'), 'Tambah VM')));
    }),
    h('div.approw', {}, s.apps.filter(a => !a.vm).map(a => h('button.app', { type: 'button', title: 'Ganti nama atau hapus', onclick: e => appMenu(e, s, a) }, a.name)),
      !q && h('button.addapp' + (pop?.app === s.id ? '.sel' : ''), { type: 'button', 'data-app': s.id, 'aria-haspopup': 'dialog', onclick: e => openApp(s, e.currentTarget) }, '+ Tambah aplikasi'),
      !q && !s.apps.length && h('span', {}, 'Pilih Hyper-V atau VMware kalau server ini menjalankan VM.')),
    (links.length > 0 || s.services.length > 0) && h('div.srvfoot', {}, links.length > 0 && h('div.chips', {}, links.map(l => h('button', { type: 'button', title: 'Lihat di switch', onclick: () => goPort(l.sw, l.n) }, `${swLabel(l.sw)} port ${l.n}`))), s.services.length > 0 && svc));
}
function viewServer() {
  const vmCount = db.servers.reduce((n, s) => n + s.vms.length, 0), state = h('span.soft');
  bind(() => {
    const st = db.servers.filter(s => !s.sample).flatMap(s => [s, ...s.vms]).filter(x => x.ip).map(x => statusOf(x.ip).c), down = st.filter(c => c === 'down').length;
    state.textContent = (live.interval === 0 ? 'Ping dimatikan' : `${st.filter(c => c === 'up').length} hidup${down ? `, ${down} mati` : ''}`);
  });
  const box = h('div'), vmTab = ui.srvTab === 'vm';
  const search = h('input.search', { type: 'search', placeholder: 'Cari server, VM, atau IP', 'aria-label': 'Cari server atau VM', value: ui.srvQ });
  const keep = binds.length;
  const paint = () => {
    binds.length = keep; // hasil gambar sebelumnya tidak perlu diperbarui lagi
    const q = ui.srvQ.trim().toLowerCase();
    const list = vmTab
      ? db.servers.flatMap(s => s.vms.map((v, i) => [s, v, i])).filter(([s, v]) => !q || [v.name, v.ip, v.role, v.os, v.app, s.name].some(t => t && t.toLowerCase().includes(q))).map(([s, v, i]) => vmSlot(s, v, i, true))
      : db.servers.map(s => serverCard(s, q)).filter(Boolean);
    box.className = list.length ? vmTab ? 'slots allvm' : 'cards' : '';
    box.replaceChildren(...(list.length ? list : [h('p.panel.soft', {}, q ? `Tidak ada yang cocok dengan "${ui.srvQ.trim()}".` : vmTab ? 'Belum ada VM. VM ditambahkan di dalam aplikasi seperti Hyper-V atau VMware.' : 'Belum ada server. Klik "Tambah server" untuk mulai.')]));
  };
  search.addEventListener('input', () => { closePort(); ui.srvQ = search.value; paint(); });
  paint();
  queueMicrotask(() => { if (pop?.vm && !document.querySelector(`[data-vm="${CSS.escape(pop.vm)}"]`)) closePort(); });
  if (ui.focusServer) { const id = ui.focusServer; ui.focusServer = null; queueMicrotask(() => { const c = [...document.querySelectorAll('.srv')].find(x => x.dataset.server === id); c?.scrollIntoView({ block: 'center' }); c?.classList.add('flash'); setTimeout(() => c?.classList.remove('flash'), 2000); }); }
  return [h('div.bar', {}, h('h1.big', {}, 'Server dan VM'), h('div.seg', { role: 'group', 'aria-label': 'Tampilkan' }, [['pc', `Physical server (${db.servers.length})`], ['vm', `VM (${vmCount})`]].map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(ui.srvTab === k), onclick: () => { closePort(); ui.srvTab = k; render(); } }, t))), state, h('span.end'), search, h('button.btn.main', { type: 'button', onclick: () => vmTab ? addVm() : editServer() }, vmTab ? 'Tambah VM' : 'Tambah server')), box];
}
