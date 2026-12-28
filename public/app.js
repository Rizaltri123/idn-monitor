'use strict';
/* ---------- util ---------- */
const $ = s => document.querySelector(s);
// Semua teks masuk lewat textContent, jadi nama server/VM tidak pernah dibaca sebagai HTML.
function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name);
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter(x => x != null && x !== false && x !== ''));
  return el;
}
const svg = (tag, attrs) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  return el;
};
const msText = v => v == null ? 'Tidak ada balasan' : `${v < 1 ? '<1' : Math.round(v)} ms`;
const pctText = v => v == null ? '-' : `${(Math.floor(v * 100) / 100).toLocaleString('id-ID')}%`;
const everyText = n => n < 60 ? `tiap ${n} detik` : `tiap ${n / 60} menit`;
const clock = t => new Date(t).toLocaleTimeString('id-ID');
const VLAN_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

/* ---------- state ---------- */
let db = null, live = { hosts: {}, events: [], lastCheck: null }, online = false;
const ui = { view: 'home', q: '', focusServer: null, ipNet: null, ipBlock: 0, ipQ: '' };
let binds = []; // bagian halaman yang diperbarui tiap hasil ping, tanpa menggambar ulang semuanya
const bind = fn => { binds.push(fn); fn(); };
let onResize = null;
addEventListener('resize', () => onResize?.());

const serverById = id => db.servers.find(s => s.id === id);
const swLabel = s => s.name + (s.unit ? ` unit ${s.unit}` : '');
const portsOf = id => db.switches.flatMap(s => Object.entries(s.ports).filter(([, p]) => p.serverId === id).map(([n]) => ({ sw: s, n: +n })));
const usedVlans = () => [...new Set([...db.vlans.map(v => v.id), ...db.switches.flatMap(s => Object.values(s.ports).map(p => p.vlan))])].filter(Boolean).sort((a, b) => a - b);
const vlanColor = id => VLAN_COLORS[usedVlans().indexOf(id)] || '#8b9aa5';
const vlanName = id => db.vlans.find(v => v.id === id)?.name || '';
const tag = x => x?.sample && h('span.tag', {}, 'contoh');

function statusOf(ip, sample) {
  if (sample) return { c: '', t: 'Tidak dicek' };
  if (!ip) return { c: '', t: 'IP belum diisi' };
  if (live.interval === 0) return { c: '', t: 'Ping dimatikan' };
  const e = live.hosts[ip];
  if (!e || e.status === 'unknown') return { c: '', t: 'Mengecek…' };
  if (e.status === 'down') return { c: 'down', t: 'Mati' };
  return { c: 'up', t: e.ms == null ? 'Hidup' : `Hidup, ${e.ms < 1 ? '<1' : Math.round(e.ms)} ms` };
}
function statusEl(ip, sample) {
  const el = h('span.st');
  bind(() => { const s = statusOf(ip, sample); el.className = 'st ' + s.c; el.textContent = s.t; });
  return el;
}

/* ---------- tooltip ---------- */
const tip = $('#tip');
function showTip(txt, x, y) {
  tip.textContent = txt; tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.max(6, Math.min(x + 12, innerWidth - r.width - 6)) + 'px';
  tip.style.top = (y + r.height + 24 > innerHeight ? y - r.height - 10 : y + 16) + 'px';
}
const hideTip = () => { tip.hidden = true; };

/* ---------- menu klik kanan ---------- */
let menuEl = null;
function closeMenu(refocus) { if (!menuEl) return; const m = menuEl; menuEl = null; m.remove(); if (refocus) m.origin?.focus(); }
// items: [teks, aksi, kelas?] atau elemen jadi
function openMenu(e, title, items) {
  e.preventDefault(); closeMenu(); hideTip();
  const item = ([t, fn, cls]) => h('button' + (cls ? '.' + cls : ''), { type: 'button', role: 'menuitem', onclick: () => { closeMenu(); fn(); } }, t);
  menuEl = h('div.menu', { role: 'menu', 'aria-label': title }, h('p', {}, title), items.filter(Boolean).map(x => Array.isArray(x) ? item(x) : x));
  menuEl.origin = e.currentTarget;
  document.body.append(menuEl);
  const r = menuEl.getBoundingClientRect(), b = e.currentTarget.getBoundingClientRect();
  const x = e.clientX || b.left + b.width / 2, y = e.clientY || b.bottom;
  menuEl.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + 'px';
  menuEl.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
  menuEl.querySelector('button')?.focus();
}
document.addEventListener('pointerdown', e => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', e => {
  if (!menuEl) return;
  const all = [...menuEl.querySelectorAll('button')], i = all.indexOf(document.activeElement);
  if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(true); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); all[(i + 1) % all.length].focus(); }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); all[(i - 1 + all.length) % all.length].focus(); }
});
addEventListener('scroll', () => closeMenu(), true);
addEventListener('resize', () => closeMenu());
const showError = (title, e) => openForm(title, [h('p', {}, e.message)], () => {}, { ok: 'Tutup' });

function setPort(sw, n, patch) {
  const { status, vlan, serverId, device, note, ip } = sw.ports[n];
  return api('PUT', 'ports', { status, vlan, serverId, device, note, ip, ...patch, switchId: sw.id, ports: [n] }).catch(e => showError('Port gagal disimpan', e));
}
function clearPort(sw, n) {
  openForm(`Lepas ${swLabel(sw)} port ${n}?`, [h('p', {}, 'Isi port ini dihapus dan statusnya menjadi Non-active.')], () => api('PUT', 'ports', { switchId: sw.id, ports: [n], status: 'idle' }), { ok: 'Lepas' });
}
function portMenu(e, sw, n) {
  const p = sw.ports[n], title = `${swLabel(sw)} port ${n}`;
  openMenu(e, title, [
    [isEmpty(p) ? 'Tambah koneksi' : 'Ubah isi port', () => openPort(sw, n, portEl(sw.id, n))],
    p.status === 'idle' ? ['Jadikan Active', () => setPort(sw, n, { status: 'up' })] : ['Jadikan Non-active', () => setPort(sw, n, { status: 'idle' })],
    !isEmpty(p) && ['Lepas koneksi', () => clearPort(sw, n), 'danger'],
  ]);
}
const switchMenu = (e, sw) => openMenu(e, swLabel(sw), [
  ['Edit switch', () => editSwitch(sw)],
  ['Isi banyak port sekaligus', () => editPorts(sw)],
  ['Tambah switch', () => editSwitch()],
  ['Hapus switch', () => deleteSwitch(sw), 'danger'],
]);
const serverMenu = (e, s) => openMenu(e, s.name, [['Buka detail dan riwayat', () => detail(s)], ['Credential', () => goVault(s)], ['Edit server dan VM', () => editServer(s)]]);

/* ---------- API ---------- */
async function api(method, url, body = {}) {
  let r;
  try { r = await fetch('/api/' + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { throw new Error('Aplikasi server tidak merespons. Pastikan aplikasinya masih berjalan.'); }
  if (r.status === 401) location.replace('/login.html');
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Gagal menyimpan');
}

/* ---------- halaman ringkasan ---------- */
function eventList(max) {
  const box = h('div.tablewrap');
  bind(() => box.replaceChildren(live.events.length
    ? h('table', {}, h('thead', {}, h('tr', {}, ['Waktu', 'Nama', 'IP', 'Perubahan'].map(t => h('th', {}, t)))), h('tbody', {}, live.events.slice(0, max).map(e => h('tr', {}, h('td.num', {}, new Date(e.at).toLocaleString('id-ID')), h('td', {}, e.name), h('td.num', {}, e.ip), h('td', {}, h('span.st.' + e.status, {}, e.status === 'up' ? 'Hidup kembali' : 'Mati'))))))
    : h('p.empty', {}, 'Belum ada server yang mati sejak pemantauan dimulai.')));
  return box;
}
function topology() {
  const links = new Map(); // satu kabel per kombinasi switch, VLAN, server
  db.switches.forEach(sw => Object.values(sw.ports).forEach(p => {
    if (p.serverId || p.vlan) links.set([sw.id, p.vlan, p.serverId].join('|'), { sw: sw.id, vlan: p.vlan || 0, srv: p.serverId });
  }));
  const paths = [...links.values()], nodes = new Map(), boxes = new Map();
  const map = h('div.map'), art = svg('svg', { 'aria-hidden': 'true' });
  const near = (kind, id) => paths.filter(l => l[kind] === id);
  const focus = (kind, id) => {
    const hot = near(kind, id), keys = new Set([kind + id]);
    hot.forEach(l => { keys.add('sw' + l.sw); keys.add('vlan' + l.vlan); if (l.srv) keys.add('srv' + l.srv); });
    map.classList.add('focus');
    nodes.forEach((el, k) => el.classList.toggle('hot', keys.has(k)));
    boxes.forEach((el, id2) => el.classList.toggle('hot', keys.has('srv' + id2)));
    const pairs = new Set(hot.flatMap(l => ['sw' + l.sw + '>vlan' + l.vlan, 'vlan' + l.vlan + '>srv' + l.srv, 'srv' + l.srv + '>vm']).concat(kind === 'srv' ? 'srv' + id + '>vm' : []));
    art.querySelectorAll('.wire').forEach(w => w.classList.toggle('hot', pairs.has(w.dataset.k)));
  };
  const blur = () => map.classList.remove('focus');
  const node = (kind, id, cls, attrs, ...kids) => {
    const el = h('button.node' + cls, { type: 'button', onpointerenter: () => focus(kind, id), onpointerleave: blur, onfocus: () => focus(kind, id), onblur: blur, ...attrs }, ...kids);
    nodes.set(kind + id, el); return el;
  };
  const vlans = [...new Set([...usedVlans(), ...paths.map(l => l.vlan)])].sort((a, b) => a - b);
  map.append(art,
    h('div.col', {}, db.switches.map(sw => {
      const on = Object.values(sw.ports).filter(p => p.status !== 'idle').length;
      return node('sw', sw.id, '.swn', { onclick: () => goPort(sw) }, h('b', {}, swLabel(sw)), h('span.soft.num', {}, `${on} dari ${sw.size} port active`), h('span.meter', {}, h('i', { style: `width:${on / sw.size * 100}%` })));
    })),
    h('div.col', {}, vlans.map(id => node('vlan', id, '.vl', { style: '--c:' + (id ? vlanColor(id) : 'var(--wire)'), onclick: () => { ui.view = 'switch'; ui.q = id ? 'vlan ' + id : ''; render(); } },
      h('b', {}, id ? `VLAN ${id}` : 'Tanpa VLAN'), h('span.soft', {}, id ? vlanName(id) || 'Belum diberi nama' : 'VLAN port belum diisi')))),
    h('div.col.end', {}, db.servers.map(s => {
      const vms = h('div.vmset', {}, s.vms.map(v => { const e = h('span.st'); bind(() => { const st = statusOf(v.ip, s.sample); e.className = 'st ' + st.c; e.textContent = v.name; e.title = `${v.ip || 'IP belum diisi'}, ${st.t}`; }); return e; }));
      if (s.vms.length) boxes.set(s.id, vms);
      return h('div.srow', {}, node('srv', s.id, '', { onclick: () => detail(s) }, h('b', {}, s.name, ' ', tag(s)), h('span.soft.num', {}, s.ip || 'IP belum diisi'), h('br'), statusEl(s.ip, s.sample)), s.vms.length ? vms : h('span.soft', {}, 'Tidak ada VM'));
    })));
  const draw = () => {
    if (!map.isConnected) return;
    const o = map.getBoundingClientRect(), done = new Set();
    art.replaceChildren();
    const wire = (k, a, b, c) => {
      if (!a || !b || done.has(k)) return; done.add(k);
      const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
      const x1 = p.right - o.left, y1 = p.top + p.height / 2 - o.top, x2 = q.left - o.left, y2 = q.top + q.height / 2 - o.top, m = (x2 - x1) / 2;
      const d = `M${x1} ${y1}C${x1 + m} ${y1} ${x2 - m} ${y2} ${x2} ${y2}`;
      const add = cls => { const w = svg('path', { d, class: 'wire ' + cls }); w.dataset.k = k; art.append(w); };
      add(c); if (c === 'up') add('flow');
    };
    const st = l => { const s = serverById(l.srv); return s ? statusOf(s.ip, s.sample).c : ''; };
    // Kabel yang dipakai bersama tampil hidup bila salah satu server di ujungnya hidup.
    const best = ls => { const c = ls.map(st); return c.includes('up') ? 'up' : c.includes('down') ? 'down' : ''; };
    paths.forEach(l => {
      wire('sw' + l.sw + '>vlan' + l.vlan, nodes.get('sw' + l.sw), nodes.get('vlan' + l.vlan), best(paths.filter(x => x.sw === l.sw && x.vlan === l.vlan)));
      if (l.srv) wire('vlan' + l.vlan + '>srv' + l.srv, nodes.get('vlan' + l.vlan), nodes.get('srv' + l.srv), st(l));
    });
    boxes.forEach((el, id) => wire('srv' + id + '>vm', nodes.get('srv' + id), el, st({ srv: id })));
  };
  onResize = draw;
  let sig = null;
  bind(() => { const n = db.servers.map(s => statusOf(s.ip, s.sample).c).join(); if (n !== sig) { sig = n; draw(); } });
  queueMicrotask(draw); document.fonts?.ready.then(draw);
  return map;
}
function viewMap() {
  return [h('div.bar', {}, h('h1.big', {}, 'Peta jaringan'), h('div.legend', { style: 'margin:0' }, h('span.st.up', {}, 'Hidup'), h('span.st.down', {}, 'Mati'), h('span.st', {}, 'Tidak dicek'))),
    h('div.panel.topo', {}, topology()), h('p.soft.small', { style: 'margin-top:10px' }, 'Arahkan mouse ke satu perangkat untuk menyorot jalurnya. Klik untuk membuka detail.')];
}
function monitored() {
  return db.servers.filter(s => !s.sample).flatMap(s => [{ name: s.name, ip: s.ip, kind: 'server', open: () => detail(s) }, ...s.vms.map(v => ({ name: v.name, ip: v.ip, kind: 'vm', open: () => detail(s, v.ip) }))])
    .concat(db.switches.map(s => ({ name: swLabel(s), ip: s.ip, kind: 'switch', open: () => goPort(s) }))).filter(x => x.ip);
}
function cabinet() {
  const bays = () => h('span.bays', { 'aria-hidden': 'true' }, Array.from({ length: 8 }, () => h('i')));
  const blanks = Math.max(1, 6 - db.servers.length);
  return h('div', {}, h('div.cab', {}, h('div.vent'),
    db.switches.map(sw => {
      const on = Object.values(sw.ports).filter(p => p.status !== 'idle').length;
      return h('button.dev', { type: 'button', 'aria-label': `${swLabel(sw)}, ${on} dari ${sw.size} port active`, onclick: () => goPort(sw), oncontextmenu: e => switchMenu(e, sw) },
        h('span.top', {}, h('b', {}, swLabel(sw)), h('span.num', {}, `${on}/${sw.size}`)),
        h('span.dots', { 'aria-hidden': 'true' }, Object.values(sw.ports).map(p => h('i' + (p.status === 'idle' ? '' : '.' + p.status)))));
    }), h('div.gap'),
    db.servers.map(s => h('button.dev.box', { type: 'button', onclick: () => detail(s), oncontextmenu: e => serverMenu(e, s) }, bays(), h('span', {}, h('b', {}, s.name), h('small.num', {}, [s.sample ? 'Data contoh' : s.ip || 'IP belum diisi', s.vms.length ? `${s.vms.length} VM` : ''].filter(Boolean).join(', '))), statusEl(s.ip, s.sample))),
    Array.from({ length: blanks }, () => h('div.blank'))),
    h('p.cabnote', {}, 'Klik perangkat untuk membuka detailnya. Urutan di gambar bukan posisi rak sebenarnya.'));
}
function beatList(hosts) {
  // Yang mati ditaruh paling atas saat halaman dibuka.
  const list = [...hosts].sort((a, b) => (statusOf(b.ip).c === 'down') - (statusOf(a.ip).c === 'down'));
  return list.map(x => {
    const bars = h('div.beats', { role: 'img', 'aria-label': `60 ping terakhir ${x.name}` }), ms = h('div.r'), up = h('div.r');
    let hist = [];
    bars.addEventListener('pointermove', e => {
      const r = bars.getBoundingClientRect(), i = Math.floor((e.clientX - r.left) / r.width * 60) - (60 - hist.length);
      if (hist[i]) showTip(`${msText(hist[i].ms)}\n${clock(hist[i].at)}`, e.clientX, e.clientY); else hideTip();
    });
    bars.addEventListener('pointerleave', hideTip);
    bind(() => {
      const e = live.hosts[x.ip]; hist = e?.history || [];
      bars.replaceChildren(...Array.from({ length: 60 - hist.length }, () => h('i')), ...hist.map(p => h(p.ms == null ? 'i.down' : 'i.up')));
      const st = statusOf(x.ip);
      ms.replaceChildren(st.c === 'down' ? h('span.st.down', {}, 'Mati') : e?.ms == null ? '-' : msText(e.ms));
      up.replaceChildren(pctText(e?.uptime), h('small', {}, '24 jam'));
    });
    return h('div.beat', {}, h('div', {}, h('button.linkish', { type: 'button', onclick: x.open }, h('b', {}, x.name)), h('span.soft.small.num', {}, x.ip)), bars, ms, up);
  });
}
function viewHome() {
  const hosts = monitored(), ports = db.switches.flatMap(s => Object.values(s.ports));
  const title = h('span'), sub = h('small'), figs = { server: h('dd.num'), vm: h('dd.num') };
  bind(() => {
    const st = hosts.map(x => ({ ...x, c: statusOf(x.ip).c })), down = st.filter(x => x.c === 'down'), up = st.filter(x => x.c === 'up');
    title.textContent = live.interval === 0 ? 'Ping sedang dimatikan' : !hosts.length ? 'Belum ada perangkat yang dipantau' : down.length ? `${down.length} perangkat mati` : up.length === hosts.length ? 'Semua perangkat hidup' : 'Mengecek perangkat…';
    title.style.color = down.length ? 'var(--down-ink)' : '';
    sub.textContent = live.interval === 0 ? 'Status hidup dan mati tidak dicek. Nyalakan lagi lewat pilihan Cek ping di menu kiri.' : down.length ? down.slice(0, 6).map(x => `${x.name} (${x.ip})`).join(', ') + (down.length > 6 ? ` dan ${down.length - 6} lainnya` : '') : hosts.length ? `${hosts.length} alamat IP dicek ${everyText(live.interval / 1000 || 5)}` : 'Tambahkan server beserta IP-nya untuk mulai memantau.';
    for (const k in figs) figs[k].textContent = `${st.filter(x => x.kind === k && x.c === 'up').length}/${st.filter(x => x.kind === k).length}`;
  });
  const fig = (dd, t) => h('div', {}, h('dt', {}, t), dd);
  return [h('div.home', {}, cabinet(), h('div.homeside', {},
    h('div.verdict', {}, h('h1', { role: 'status' }, title, sub), h('dl', {}, fig(figs.server, 'server hidup'), fig(figs.vm, 'VM hidup'), fig(h('dd.num', {}, `${ports.filter(p => p.status !== 'idle').length}/${ports.length}`), 'port active'), fig(h('dd.num', {}, String(usedVlans().length)), 'VLAN'))),
    h('div.panel', {}, h('div.phead', {}, h('h2', {}, 'Respons ping'), h('button.btn', { type: 'button', onclick: () => editServer() }, 'Tambah server')), hosts.length ? beatList(hosts) : h('p.empty', {}, 'Belum ada IP yang dicek.')),
    h('div.panel', {}, h('h2', {}, 'Mati dan hidup terakhir'), eventList(8))))];
}

/* ---------- riwayat server ---------- */
function detail(s, ip) {
  let range = '1h', host = ip || s.ip, seq = 0;
  const body = h('div'), stats = h('dl.stats'), err = h('p.err', { role: 'alert' });
  const targets = [[s.ip, s.name], ...s.vms.map(v => [v.ip, v.name])].filter(t => t[0]);
  const seg = h('div.seg', { role: 'group', 'aria-label': 'Rentang waktu' });
  const names = { '1h': '1 jam', '24h': '24 jam', '7d': '7 hari', '30d': '30 hari' };
  const load = async () => {
    seg.replaceChildren(...Object.entries(names).map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(k === range), onclick: () => { range = k; load(); } }, t)));
    if (s.sample || !host) { body.replaceChildren(h('p.empty', {}, s.sample ? 'Data contoh tidak di-ping, jadi belum ada riwayat.' : 'Isi IP server ini supaya mulai dicek.')); return; }
    const me = ++seq; err.textContent = '';
    try {
      const r = await fetch(`/api/history?ip=${encodeURIComponent(host)}&range=${range}`); if (!r.ok) throw 0;
      const d = await r.json(); if (me !== seq) return;
      const ok = d.points.reduce((a, p) => a + p.ok, 0), fail = d.points.reduce((a, p) => a + p.fail, 0), sum = d.points.reduce((a, p) => a + (p.avg || 0) * p.ok, 0);
      const st = (k, v) => h('div', {}, h('dt', {}, k), h('dd.num', {}, v));
      stats.replaceChildren(st('Hidup', pctText(ok + fail ? ok / (ok + fail) * 100 : null)), st('Rata-rata respons', ok ? msText(sum / ok) : '-'), st('Paling lambat', ok ? msText(Math.max(...d.points.map(p => p.max || 0))) : '-'), st('Ping gagal', `${fail} dari ${ok + fail}`));
      body.replaceChildren(d.points.length ? historyChart(d) : h('p.empty', {}, 'Belum ada riwayat di rentang ini.'));
    } catch { if (me === seq) err.textContent = 'Riwayat gagal dimuat. Coba lagi.'; }
  };
  const pick = h('select.search', { 'aria-label': 'Perangkat', onchange: () => { host = pick.value; load(); } }, targets.map(([ip, n]) => h('option', { value: ip }, `${n} (${ip})`)));
  if (host) pick.value = host;
  dlg.className = 'wide';
  dlg.replaceChildren(h('div.detail', {}, h('div.bar', {}, h('h2', {}, s.name, ' ', tag(s)), h('button.btn.end', { type: 'button', onclick: () => { ui.view = 'server'; ui.focusServer = s.id; dlg.close(); render(); } }, 'Lihat kartu server'), h('button.btn', { type: 'button', onclick: () => { dlg.close(); goVault(s); } }, 'Credential'), h('button.btn', { type: 'button', onclick: () => editServer(s) }, 'Edit'), h('button.btn', { type: 'button', onclick: () => dlg.close() }, 'Tutup')),
    h('div.bar', {}, seg, targets.length > 1 && pick), stats, body, err));
  if (!dlg.open) dlg.showModal();
  load();
}
function historyChart({ points, minutes, step }) {
  const W = 920, H = 230, L = 52, R = 12, T = 12, B = 26, now = Math.floor(Date.now() / 60000), from = now - minutes;
  const max = Math.max(5, ...points.map(p => p.avg || 0)) * 1.1;
  const x = m => L + (m - from) / minutes * (W - L - R), y = v => H - B - v / max * (H - T - B);
  const el = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Grafik rata-rata waktu respons' });
  const label = (tx, ty, t, a) => { const e = svg('text', { x: tx, y: ty, 'text-anchor': a }); e.textContent = t; el.append(e); };
  const when = m => new Date(m * 60000).toLocaleString('id-ID', minutes > 1440 ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
  [0, .5, 1].forEach(f => { const v = max / 1.1 * f; el.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), style: 'stroke:var(--line)' })); label(L - 8, y(v) + 4, `${Math.round(v * 10) / 10} ms`, 'end'); });
  [0, .25, .5, .75, 1].forEach(f => label(L + f * (W - L - R), H - 6, when(from + f * minutes), f === 0 ? 'start' : f === 1 ? 'end' : 'middle'));
  const bw = Math.max(2, step / minutes * (W - L - R));
  points.filter(p => p.fail).forEach(p => el.append(svg('rect', { x: Math.max(L, x(p.m)), y: T, width: bw, height: H - T - B, style: `fill:var(--down);opacity:${.25 + .6 * p.fail / (p.ok + p.fail)}` })));
  let d = '', prev = null;
  points.forEach(p => { if (p.avg == null) { prev = null; return; } d += `${prev != null && p.m - prev <= step ? 'L' : 'M'}${x(p.m).toFixed(1)} ${y(p.avg).toFixed(1)}`; prev = p.m; });
  if (d) el.append(svg('path', { d, fill: 'none', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', style: 'stroke:var(--chart)' }));
  if (points.length === 1 && points[0].avg != null) el.append(svg('circle', { cx: x(points[0].m), cy: y(points[0].avg), r: 4, style: 'fill:var(--chart)' }));
  const cross = svg('line', { y1: T, y2: H - B, visibility: 'hidden', style: 'stroke:var(--ink)' }); el.append(cross);
  const info = p => `${p.avg == null ? 'Tidak ada balasan' : msText(p.avg) + ' rata-rata'}${p.fail ? `\n${p.fail} dari ${p.ok + p.fail} ping gagal` : ''}\n${when(p.m)}`;
  el.addEventListener('pointermove', e => {
    const m = el.getScreenCTM().inverse(), px = e.clientX * m.a + m.e;
    const p = points.reduce((a, b) => Math.abs(x(b.m) - px) < Math.abs(x(a.m) - px) ? b : a);
    cross.setAttribute('x1', x(p.m)); cross.setAttribute('x2', x(p.m)); cross.setAttribute('visibility', 'visible');
    dlg.append(tip); showTip(info(p), e.clientX, e.clientY); // tooltip harus di dalam dialog agar tidak tertutup
  });
  el.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
  return h('div', {}, el, h('p.soft', { style: 'font-size:13px' }, 'Garis: rata-rata waktu respons. Blok merah: ada ping yang gagal.'),
    h('details', {}, h('summary', {}, 'Lihat sebagai tabel'), h('div.tablewrap', { style: 'max-height:240px;overflow:auto;margin-top:8px' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Waktu'), h('th.r', {}, 'Rata-rata'), h('th.r', {}, 'Paling lambat'), h('th.r', {}, 'Gagal'))), h('tbody', {}, [...points].reverse().map(p => h('tr', {}, h('td.num', {}, when(p.m)), h('td.r', {}, p.avg == null ? '-' : msText(p.avg)), h('td.r', {}, p.avg == null ? '-' : msText(p.max)), h('td.r', {}, String(p.fail)))))))));
}

/* ---------- halaman switch ---------- */
function matches(sw, n, p) {
  const q = ui.q.trim().toLowerCase();
  if (!q) return true;
  const v = q.match(/^vlan\s*(\d+)$/);
  if (v) return p.vlan === +v[1];
  const s = serverById(p.serverId);
  return [swLabel(sw), sw.model, p.ip, p.device, p.note, vlanName(p.vlan), s?.name, s?.ip, ...(s?.vms || []).flatMap(m => [m.name, m.ip])]
    .some(t => t && t.toLowerCase().includes(q)) || String(p.vlan ?? '') === q;
}
const STATUS = { up: 'Active', idle: 'Non-active' };
// Tanpa nomor port: cukup menuju switch-nya.
function goPort(sw, n) {
  ui.view = 'switch'; ui.q = ''; render();
  const el = document.querySelector(`[data-port="${sw.id}:${n || 1}"]`);
  el?.closest('.unit').scrollIntoView({ block: 'center' });
  if (n && el) openPort(sw, n, el);
}

const isEmpty = p => p.status === 'idle' && !p.vlan && !p.serverId && !p.device && !p.note && !p.ip;
function portBtn(sw, n) {
  const p = sw.ports[n], s = serverById(p.serverId), on = p.status !== 'idle';
  const b = h('button.port' + (on ? '.up' : ''), { type: 'button', 'data-port': `${sw.id}:${n}`, 'aria-haspopup': 'dialog' }, h('span.no', {}, String(n)), h('span.jack'));
  if (on && ui.plug === `${sw.id}:${n}`) b.classList.add('plug');
  if (!matches(sw, n, p)) b.classList.add('dim');
  if (isEmpty(p)) b.classList.add('add');
  const info = [`Port ${n}: ${STATUS[p.status]}`, p.vlan && `VLAN ${p.vlan} ${vlanName(p.vlan)}`.trim(), s?.name || p.device, p.ip || s?.ip, p.note, isEmpty(p) && 'Klik untuk menambah'].filter(Boolean);
  b.setAttribute('aria-label', `${swLabel(sw)}, ${info.join(', ')}`);
  b.addEventListener('pointermove', e => { if (!pop) showTip(info.join('\n'), e.clientX, e.clientY); });
  b.addEventListener('pointerleave', hideTip);
  b.addEventListener('click', () => switchPort(sw.id, n));
  b.addEventListener('contextmenu', e => { if (pop?.dirty) return e.preventDefault(); closePort(); portMenu(e, sw, n); });
  return b;
}

/* ---------- kotak port: lihat dan ubah di tempat ---------- */
let pop = null; // {el, sw, n, dirty, save}
const portEl = (id, n) => document.querySelector(`[data-port="${id}:${n}"]`);
function paintSel() { document.querySelectorAll('.port').forEach(b => b.classList.toggle('sel', !!pop && b.dataset.port === `${pop.sw}:${pop.n}`)); }
function closePort(refocus) {
  if (!pop) return;
  const { el, sw, n } = pop; pop = null; el.remove(); paintSel();
  if (refocus) portEl(sw, n)?.focus();
}
// Isian yang belum disimpan pada port sebelumnya disimpan dulu sebelum pindah.
async function switchPort(id, n) {
  if (pop && pop.sw === id && pop.n === n) return closePort();
  if (pop?.dirty && !await pop.save()) return;
  const sw = db.switches.find(s => s.id === id);
  if (sw) openPort(sw, n, portEl(id, n));
}
// Satu isian untuk server maupun perangkat lain; nama yang cocok dengan server otomatis tersambung.
function linkField(p) {
  const id = 'srv-list', s = serverById(p?.serverId);
  const input = h('input', { name: 'link', value: s?.name || p?.device || '', list: id, autocomplete: 'off', placeholder: 'Nama server atau perangkat' });
  return { el: h('label.f', {}, 'Terhubung ke', input, h('datalist', { id }, db.servers.map(x => h('option', { value: x.name }, x.ip)))),
    read: () => { const v = input.value.trim(), m = s && s.name === v ? s : db.servers.find(x => x.name.toLowerCase() === v.toLowerCase()); return { serverId: m?.id || null, device: m ? '' : v }; } };
}
function statusToggle(value) {
  let v = value;
  const btns = ['up', 'idle'].map(k => h('button', { type: 'button', onclick: () => { set(k); el.dispatchEvent(new Event('input', { bubbles: true })); } }, STATUS[k]));
  const set = k => { v = k; btns.forEach((b, i) => b.setAttribute('aria-pressed', String(['up', 'idle'][i] === v))); };
  const el = h('div.seg.wide', { role: 'group', 'aria-label': 'Status port' }, btns); set(v);
  return { el, set, get: () => v };
}
function openPort(sw, n, anchor) {
  closePort(); closeMenu(); hideTip();
  const p = sw.ports[n], s = serverById(p.serverId), blank = isEmpty(p);
  const st = statusToggle(p.status), link = linkField(p), err = h('p.err', { role: 'alert' });
  const ipIn = h('input', { name: 'ip', value: p.ip || '', autocomplete: 'off', placeholder: s?.ip || '192.168.70.25' });
  const find = h('button.linkish', { type: 'button', onclick: () => {
    const sub = freeIn(), ip = sub && nextFree(sub);
    err.textContent = ip ? '' : 'Tidak ada IP kosong di subnet VLAN ini.';
    if (ip) { ipIn.value = ip; ipIn.dispatchEvent(new Event('input', { bubbles: true })); ipIn.focus(); }
  } }, 'Ambil IP kosong');
  const freeIn = () => subnets().find(x => x.v.id === +form.elements.vlan.value);
  const form = h('form', {},
    h('div.pophead', {}, h('div', {}, h('b', {}, blank ? `Tambah ke port ${n}` : `Port ${n}`), h('span.soft', {}, swLabel(sw))), h('button.x', { type: 'button', 'aria-label': 'Tutup', onclick: () => closePort(true) }, '×')),
    !blank && st.el,
    link.el,
    s && h('div.popinfo', {}, h('div.row', {}, h('button.linkish', { type: 'button', onclick: () => { closePort(); detail(s); } }, s.ip || s.name), statusEl(s.ip, s.sample)), s.vms.length > 0 && h('div.soft', {}, `VM: ${s.vms.map(v => v.name).join(', ')}`)),
    field('VLAN', 'vlan', p.vlan, { type: 'number', min: 1, max: 4094, placeholder: 'Nomor VLAN', list: 'vlan-list' }), h('datalist', { id: 'vlan-list' }, db.vlans.map(v => h('option', { value: v.id }, v.name))),
    h('div.f', {}, h('div.row', {}, h('label', { for: 'pop-ip' }, 'IP address'), find), ipIn),
    field('Catatan', 'note', p.note), err,
    h('div.popacts', {}, h('button.btn.main', {}, blank ? 'Tambah' : 'Simpan'), !blank && h('button.btn.danger', { type: 'button', onclick: () => { closePort(); clearPort(sw, n); } }, 'Lepas')));
  const me = pop = { el: h('div.pop', { role: 'dialog', 'aria-label': `${swLabel(sw)} port ${n}` }, form), sw: sw.id, n, dirty: false };
  me.save = async () => {
    if (!form.reportValidity()) return false;
    const d = Object.fromEntries(new FormData(form));
    // Port kosong yang ditambah langsung Active.
    const status = blank ? 'up' : st.get();
    if (status === 'up' && p.status === 'idle') { ui.plug = `${sw.id}:${n}`; setTimeout(() => { ui.plug = null; }, 1200); }
    try { await api('PUT', 'ports', { switchId: sw.id, ports: [n], status, vlan: d.vlan, note: d.note, ip: d.ip, ...link.read() }); me.dirty = false; return true; }
    catch (e) { err.textContent = e.message; return false; }
  };
  ipIn.id = 'pop-ip';
  // Hanya ditawarkan bila subnet VLAN-nya diketahui.
  const offer = () => { find.hidden = !freeIn(); };
  offer();
  form.addEventListener('input', () => { me.dirty = true; offer(); });
  form.addEventListener('submit', async e => { e.preventDefault(); if (await me.save() && pop === me) closePort(true); });
  me.el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closePort(true); } });
  document.body.append(me.el);
  const a = anchor.getBoundingClientRect(), r = me.el.getBoundingClientRect();
  const below = a.bottom + 10 + r.height <= innerHeight || a.top - 10 - r.height < 0;
  me.el.style.left = Math.max(8, Math.min(a.left + a.width / 2 - r.width / 2, innerWidth - r.width - 24)) + scrollX + 'px';
  me.el.style.top = (below ? a.bottom + 10 : a.top - 10 - r.height) + scrollY + 'px';
  paintSel(); form.querySelector(blank && innerWidth > 860 ? '[name=link]' : 'button').focus({ preventScroll: true });
}
document.addEventListener('pointerdown', e => { if (pop && !pop.dirty && !pop.el.contains(e.target) && !e.target.closest('.port, dialog')) closePort(); });
function rack() {
  if (!db.switches.length) return h('p.empty', {}, 'Belum ada switch. Klik "Tambah switch" untuk mulai.');
  return h('div.rackwrap', { id: 'rack' }, h('div.rack', {}, db.switches.map(sw => {
    const on = Object.values(sw.ports).filter(p => p.status !== 'idle').length;
    return h('div.unit', {},
      h('button.uname', { type: 'button', title: 'Edit switch', onclick: () => editSwitch(sw), oncontextmenu: e => switchMenu(e, sw) },
        h('b', {}, swLabel(sw)), h('span', {}, [sw.model, `${on} dari ${sw.size} active`].filter(Boolean).join(', ')), sw.ip && statusEl(sw.ip)),
      h('div.groups', {}, Array.from({ length: Math.ceil(sw.size / 12) }, (_, g) =>
        h('div.group', {}, Array.from({ length: Math.min(12, sw.size - g * 12) }, (_, i) => portBtn(sw, g * 12 + i + 1))))));
  })));
}
function vmBox(v, sample) {
  const el = h('div.vm', {}, h('b', {}, v.name), h('div.num', {}, v.ip || 'IP belum diisi'), h('div.soft', {}, [v.role, v.os].filter(Boolean).join(', ')), statusEl(v.ip, sample));
  bind(() => { el.className = 'vm ' + statusOf(v.ip, sample).c; });
  return el;
}
function viewSwitch() {
  const all = db.switches.flatMap(s => Object.values(s.ports)), on = all.filter(p => p.status !== 'idle').length;
  const hit = h('span.soft', { 'aria-live': 'polite' });
  const search = h('input.search', { type: 'search', placeholder: 'Cari server, IP, atau VLAN', 'aria-label': 'Cari port', value: ui.q });
  const apply = () => {
    let c = 0;
    document.querySelectorAll('.port').forEach(b => {
      const [id, n] = b.dataset.port.split(':'), sw = db.switches.find(s => s.id === id);
      const m = matches(sw, +n, sw.ports[n]); c += m; b.classList.toggle('dim', !m);
    });
    hit.textContent = ui.q.trim() ? `${c} port cocok` : '';
  };
  search.addEventListener('input', () => { ui.q = search.value; apply(); });
  queueMicrotask(() => { if (pop && !portEl(pop.sw, pop.n)) closePort(); paintSel(); apply(); });
  return [
    h('div.bar', {}, h('h1.big', {}, 'Switch'), h('div.legend', {}, h('span', {}, h('i.on'), `Active (${on})`), h('span', {}, h('i'), `Non-active (${all.length - on})`)), hit,
      h('span.end'), search, h('button.btn.main', { type: 'button', onclick: () => editSwitch() }, 'Tambah switch')),
    rack(),
  ];
}

/* ---------- halaman server ---------- */
function spark(ip) {
  const W = 360, H = 46;
  const now = h('b.num'), el = svg('svg', { class: 'spark', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Grafik waktu respons ping' });
  let hist = [];
  const draw = hover => {
    const e = live.hosts[ip]; hist = e?.history || [];
    const off = 60 - hist.length, x = i => (i + off) * (W / 59);
    const max = Math.max(5, ...hist.map(p => p.ms || 0)), y = v => H - 3 - (v / max) * (H - 10);
    el.replaceChildren(svg('line', { x1: 0, x2: W, y1: H - 1, y2: H - 1, style: 'stroke:var(--line)', 'vector-effect': 'non-scaling-stroke' }));
    let d = '', pen = false;
    hist.forEach((p, i) => {
      if (p.ms == null) { pen = false; el.append(svg('line', { x1: x(i), x2: x(i), y1: 4, y2: H - 1, style: 'stroke:var(--down)', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' })); return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.ms).toFixed(1)}`; pen = true;
    });
    if (d) el.append(svg('path', { d, fill: 'none', style: 'stroke:var(--chart)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }));
    if (hover != null && hist[hover]) el.append(svg('line', { x1: x(hover), x2: x(hover), y1: 0, y2: H, style: 'stroke:var(--ink)', 'vector-effect': 'non-scaling-stroke' }));
    const last = hist.at(-1);
    now.textContent = !last ? live.interval === 0 ? 'Dimatikan' : 'Menunggu' : last.ms == null ? 'Tidak ada balasan' : `${last.ms < 1 ? '<1' : Math.round(last.ms)} ms (puncak ${Math.max(1, Math.round(Math.max(...hist.map(p => p.ms || 0))))} ms)`;
  };
  el.addEventListener('pointermove', e => {
    if (!hist.length) return;
    const r = el.getBoundingClientRect(), i = Math.max(0, Math.min(hist.length - 1, Math.round((e.clientX - r.left) / r.width * 59) - (60 - hist.length)));
    draw(i); const p = hist[i];
    showTip(`${p.ms == null ? 'Tidak ada balasan' : (p.ms < 1 ? '<1' : Math.round(p.ms)) + ' ms'}\n${clock(p.at)}`, e.clientX, e.clientY);
  });
  el.addEventListener('pointerleave', () => { hideTip(); draw(); });
  bind(() => draw());
  return h('div', {}, h('div.sparkhead', {}, 'Respons ping', now), el);
}
function serverCard(s) {
  const links = portsOf(s.id), svc = h('dd');
  if (s.services.length) bind(() => {
    svc.replaceChildren(...s.services.map(p => { const v = live.hosts[s.ip]?.services?.[p]; const ok = s.sample ? null : v; return h('span.st' + (ok === true ? '.up' : ok === false ? '.down' : ''), { style: 'margin-right:12px' }, `${p} ${ok === true ? 'terbuka' : ok === false ? 'tertutup' : 'tidak dicek'}`); }));
  });
  const fact = (k, v) => v && [h('dt', {}, k), v.nodeType ? v : h('dd', {}, v)];
  return h('article.srv', { 'data-server': s.id },
    h('div.chassis', {}, h('div.bays', { 'aria-hidden': 'true' }, Array.from({ length: 8 }, () => h('i'))),
      h('div.who', {}, h('h3', {}, s.name, ' ', tag(s)), h('div.ip.num', {}, s.ip || 'IP belum diisi')), h('div.unit-st', {}, darkStatus(s))),
    h('div.inner', {},
      h('dl.facts', {}, fact('Fungsi', s.role), fact('Sistem', s.os), fact('Lokasi', s.location), s.services.length ? fact('Layanan', svc) : null),
      !s.sample && s.ip && spark(s.ip),
      !s.sample && s.ip && uptimeLine(s.ip),
      h('h4', {}, `VM (${s.vms.length})`),
      s.vms.length ? h('div.vmgrid', {}, s.vms.map(v => vmBox(v, s.sample))) : h('p.soft', {}, 'Tidak ada VM.'),
      h('h4', {}, 'Terhubung ke port'),
      links.length ? h('div.chips', {}, links.map(l => h('button', { type: 'button', onclick: () => goPort(l.sw, l.n) }, `${swLabel(l.sw)} port ${l.n}`))) : h('p.soft', {}, 'Belum ada port yang diarahkan ke server ini.'),
      h('div.foot', {}, !s.sample && s.ip && h('button.btn', { type: 'button', onclick: () => detail(s) }, 'Riwayat'), h('button.btn', { type: 'button', onclick: () => goVault(s) }, 'Credential'), h('button.btn', { type: 'button', onclick: () => editServer(s) }, 'Edit server dan VM'))));
}
function darkStatus(s) { const e = statusEl(s.ip, s.sample); bind(() => { e.style.color = e.classList.contains('down') ? '' : 'inherit'; }); return e; }
function uptimeLine(ip) {
  const b = h('b.num');
  bind(() => { b.textContent = pctText(live.hosts[ip]?.uptime); });
  return h('div.sparkhead', { style: 'margin-top:8px' }, 'Hidup dalam 24 jam terakhir', b);
}
function viewServer() {
  const rows = db.servers.flatMap(s => [{ ...s, kind: 'Server', srv: s }, ...s.vms.map(v => ({ ...v, kind: 'VM', host: s.name, srv: s }))]);
  const sum = h('span.big.num');
  bind(() => {
    const st = rows.filter(r => !r.srv.sample && r.ip).map(r => statusOf(r.ip).c);
    const down = st.filter(c => c === 'down').length;
    sum.textContent = live.interval === 0 ? 'Ping sedang dimatikan' : `${st.filter(c => c === 'up').length} dari ${st.length} server dan VM hidup` + (down ? `, ${down} mati` : '');
  });
  if (ui.focusServer) { const id = ui.focusServer; ui.focusServer = null; queueMicrotask(() => { const c = [...document.querySelectorAll('.srv')].find(x => x.dataset.server === id); c?.scrollIntoView({ block: 'center' }); c?.classList.add('flash'); setTimeout(() => c?.classList.remove('flash'), 2000); }); }
  return [
    h('div.bar', {}, sum, h('button.btn.main.end', { type: 'button', onclick: () => editServer() }, 'Tambah server')),
    db.servers.length ? h('div.cards', {}, db.servers.map(serverCard)) : h('p.empty', {}, 'Belum ada server. Klik "Tambah server" untuk mulai memantau.'),
    h('section', {}, h('h2', {}, 'Daftar IP'), h('div.tablewrap', {}, h('table', {}, h('thead', {}, h('tr', {}, ['Status', 'Nama', 'IP', 'Jenis', 'Berjalan di', 'Fungsi', 'Sistem'].map(t => h('th', {}, t)))),
      h('tbody', {}, rows.map(r => h('tr', {}, h('td', {}, statusEl(r.ip, r.srv.sample)), h('td', {}, h('b', {}, r.name), ' ', tag(r.srv)), h('td.num', {}, r.ip || '-'), h('td', {}, r.kind), h('td', {}, r.host || '-'), h('td', {}, r.role || '-'), h('td', {}, r.os || '-'))))))),
    h('section', {}, h('h2', {}, 'Riwayat mati dan hidup'), eventList(30)),
  ];
}

/* ---------- halaman VLAN ---------- */
function viewVlan() {
  const ids = usedVlans();
  return [
    h('div.bar', {}, h('span.big', {}, `${ids.length} VLAN`), h('button.btn.main.end', { type: 'button', onclick: editVlans }, 'Edit daftar VLAN')),
    h('div.tablewrap', {}, ids.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'VLAN'), h('th', {}, 'Nama'), h('th', {}, 'Subnet'), h('th.r', {}, 'Jumlah port'), h('th', {}, 'Server'), h('th'))),
      h('tbody', {}, ids.map(id => {
        const v = db.vlans.find(x => x.id === id), ps = db.switches.flatMap(s => Object.values(s.ports)).filter(p => p.vlan === id);
        const names = [...new Set(ps.map(p => serverById(p.serverId)?.name).filter(Boolean))];
        return h('tr', {}, h('td.num', {}, h('span.sw', { style: 'background:' + vlanColor(id) }), String(id)), h('td', {}, v?.name || '-', ' ', tag(v)), h('td.num', {}, v && parseSubnet(v.subnet) ? h('button.linkish', { type: 'button', onclick: () => { ui.view = 'ip'; ui.ipNet = id; ui.ipBlock = 0; render(); } }, v.subnet) : v?.subnet || '-'), h('td.r', {}, String(ps.length)), h('td', {}, names.join(', ') || '-'),
          h('td', {}, h('button.linkish', { type: 'button', onclick: () => { ui.view = 'switch'; ui.q = 'vlan ' + id; render(); } }, 'Lihat di switch')));
      }))) : h('p.empty', {}, 'Belum ada VLAN.')),
  ];
}

/* ---------- form ---------- */
const dlg = $('#dlg');
dlg.addEventListener('close', () => { document.body.append(tip); hideTip(); });
function openForm(title, fields, onsave, { del, ok = 'Simpan' } = {}) {
  const err = h('p.err', { role: 'alert' });
  const run = async fn => { err.textContent = ''; try { await fn(); dlg.close(); } catch (e) { err.textContent = e.message; } };
  const form = h('form', { onsubmit: e => { e.preventDefault(); run(() => onsave(Object.fromEntries(new FormData(form)))); } },
    h('h2', {}, title), fields, err,
    h('div.acts', {}, del && h('button.btn.danger', { type: 'button', onclick: del }, 'Hapus'), h('button.btn', { type: 'button', onclick: () => dlg.close() }, 'Batal'), h('button.btn.main', {}, ok)));
  dlg.className = '';
  dlg.replaceChildren(form);
  if (!dlg.open) dlg.showModal();
}
const field = (label, name, value, extra = {}, hint) => h('label.f', {}, label, h('input', { name, value: value ?? '', autocomplete: 'off', ...extra }), hint && h('small', {}, hint));
const select = (label, name, value, opts) => { const s = h('select', { name }, opts.map(([v, t]) => h('option', { value: v }, t))); s.value = value; return h('label.f', {}, label, s); };

function parseRange(str, max) {
  const out = new Set();
  for (const part of str.split(',').map(x => x.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/), a = m && +m[1], b = m && +(m[2] || m[1]);
    if (!m || a < 1 || b > max || a > b) throw new Error(`Port "${part}" tidak valid. Contoh: 1-12, 15`);
    for (let i = a; i <= b; i++) out.add(i);
  }
  if (!out.size) throw new Error('Isi minimal satu nomor port');
  return [...out];
}
function editPorts(sw) {
  const st = statusToggle('up'), link = linkField();
  openForm(`Isi banyak port ${swLabel(sw)}`, [
    field('Nomor port', 'ports', '', { required: true, placeholder: '1-12, 15' }, 'Isi lama port yang disebut akan diganti.'),
    st.el, h('div.two', {}, field('VLAN', 'vlan', '', { type: 'number', min: 1, max: 4094 }), link.el), field('Catatan', 'note', ''),
  ], d => api('PUT', 'ports', { switchId: sw.id, ports: parseRange(d.ports, sw.size), status: st.get(), vlan: d.vlan, note: d.note, ...link.read() }));
}
function editSwitch(sw) {
  openForm(sw ? `Edit ${swLabel(sw)}` : 'Tambah switch', [
    h('div.two', {}, field('Nama', 'name', sw?.name, { required: true, placeholder: 'Contoh: IDN-ACCESS-03' }), field('Model', 'model', sw?.model, { placeholder: 'Contoh: C9300' })),
    h('div.two', {}, select('Jumlah port', 'size', String(sw?.size || 48), [8, 12, 16, 24, 48].map(n => [String(n), `${n} port`])), field('Nomor unit', 'unit', sw?.unit, { type: 'number', min: 1, max: 99 }, 'Isi jika beberapa switch memakai nama yang sama (stack).')),
    field('IP manajemen', 'ip', sw?.ip, {}, 'Jika diisi, switch ini ikut dicek saat ping menyala.'),
  ], d => api(sw ? 'PUT' : 'POST', 'switches' + (sw ? '/' + sw.id : ''), d), { ok: sw ? 'Simpan' : 'Tambah switch', del: sw && (() => deleteSwitch(sw)) });
}
function deleteSwitch(sw) {
  const used = Object.values(sw.ports).filter(p => p.status !== 'idle').length;
  openForm(`Hapus ${swLabel(sw)}?`, [h('p', {}, `Switch ini beserta data ${sw.size} port-nya (${used} active) dihapus permanen. Server dan VM tidak ikut terhapus.`)], () => api('DELETE', 'switches/' + sw.id), { ok: 'Hapus switch' });
}
function rowsEditor(cls, cols, items, addText) {
  const box = h('div');
  const add = v => { const r = h('div.vmrow' + cls, {}, cols.map(([k, t]) => h('input', { 'data-k': k, placeholder: t, 'aria-label': t, value: v?.[k] ?? '' })), h('button.btn', { type: 'button', 'aria-label': 'Hapus baris', onclick: () => r.remove() }, 'Hapus')); box.append(r); return r; };
  items.forEach(add);
  return { el: h('div', {}, box, h('button.btn', { type: 'button', onclick: () => add().querySelector('input').focus() }, addText)),
    read: () => [...box.children].map(r => Object.fromEntries([...r.querySelectorAll('input')].map(i => [i.dataset.k, i.value.trim()]))).filter(o => Object.values(o).some(Boolean)) };
}
function editServer(s) {
  const vms = rowsEditor('', [['name', 'Nama VM'], ['ip', 'IP'], ['os', 'Sistem'], ['role', 'Fungsi']], s?.vms || [], 'Tambah VM');
  openForm(s ? `Edit ${s.name}` : 'Tambah server', [
    s?.sample && h('p.soft', {}, 'Ini data contoh. Setelah disimpan, server ini dianggap asli dan mulai di-ping.'),
    h('div.two', {}, field('Nama server', 'name', s?.name, { required: true }), field('IP atau hostname', 'ip', s?.ip)),
    h('div.two', {}, field('Fungsi', 'role', s?.role), field('Sistem', 'os', s?.os)),
    h('div.two', {}, field('Lokasi', 'location', s?.location), field('Port layanan yang dicek', 'services', s?.services.join(', '), {}, 'Contoh: 443, 3389')),
    h('div.f', {}, 'VM di dalam server', vms.el),
  ], d => api(s ? 'PUT' : 'POST', 'servers' + (s ? '/' + s.id : ''), { ...d, vms: vms.read() }),
  { del: s && (() => openForm(`Hapus ${s.name}?`, [h('p', {}, `Server ini dan ${s.vms.length} VM di dalamnya akan dihapus. Port yang mengarah ke sini menjadi kosong tujuannya.`)], () => api('DELETE', 'servers/' + s.id), { ok: 'Hapus server' })) });
}
function editVlans() {
  const r = rowsEditor('.v3', [['id', 'Nomor'], ['name', 'Nama'], ['subnet', 'Subnet, contoh 192.168.70.0/24']], db.vlans, 'Tambah VLAN');
  openForm('Daftar VLAN', [r.el], () => api('PUT', 'vlans', { vlans: r.read() }));
}

/* ---------- render ---------- */
const ICONS = {
  home: 'M4 3h16v18H4zM4 9h16M4 15h16M8 6h.01M8 12h.01M8 18h.01', map: 'M9 5a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0zM20 12a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0zM9 19a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0zM8.700 6.200l6.500 4.500M8.700 17.800l6.500-4.500',
  switch: 'M2 7h20v10H2zM6 13v-2h2v2M11 13v-2h2v2M16 13v-2h2v2', server: 'M4 3h16v7H4zM4 14h16v7H4zM8 6.500h.01M8 17.500h.01M12 6.500h5M12 17.500h5',
  ip: 'M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4zM4 16h4v4H4zM10 16h4v4h-4zM16 16h4v4h-4z',
  vlan: 'M12 3l9 5-9 5-9-5zM3 12.500l9 5 9-5M3 17l9 5 9-5', vault: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4M12 15v2',
};
const VIEWS = { home: ['Ringkasan', viewHome], switch: ['Switch', viewSwitch], server: ['Server dan VM', viewServer], map: ['Peta jaringan', viewMap], ip: ['IP Address', () => viewIp()], vlan: ['VLAN', viewVlan], vault: ['Credential', () => viewVault()] };
const navIcon = k => { const e = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }); e.append(svg('path', { d: ICONS[k] })); return e; };
function render() {
  if (!db) return;
  if (pop && ui.view !== 'switch') closePort();
  binds = []; onResize = null; hideTip(); closeMenu();
  const scroll = $('#rack')?.scrollLeft || 0;
  $('#tabs').replaceChildren(...Object.entries(VIEWS).map(([k, [t]]) => h('button', { type: 'button', 'aria-current': ui.view === k && 'page', onclick: () => { if (k === 'vault') vlt.q = ''; ui.view = k; render(); scrollTo(0, 0); } }, navIcon(k), t, k === 'server' && navBadge())));
  const sample = db.servers.some(s => s.sample) || db.vlans.some(v => v.sample) || db.switches.some(s => Object.values(s.ports).some(p => p.sample));
  $('#banner').replaceChildren(...(sample ? [h('span', {}, 'Data VLAN, server, dan VM berlabel "contoh" bukan data asli dan tidak di-ping.'), h('button.btn', { type: 'button', onclick: () => openForm('Hapus semua data contoh?', [h('p', {}, 'VLAN, server, dan VM contoh dihapus. Port yang diisi data contoh menjadi Non-active.')], () => api('DELETE', 'samples'), { ok: 'Hapus data contoh' }) }, 'Hapus data contoh')] : []));
  $('#view').replaceChildren(...VIEWS[ui.view][1]());
  if ($('#rack')) $('#rack').scrollLeft = scroll;
}
function navBadge() {
  const b = h('span.bad.num');
  bind(() => { const n = db.servers.filter(s => !s.sample).flatMap(s => [s, ...s.vms]).filter(x => statusOf(x.ip).c === 'down').length; b.hidden = !n; b.textContent = n; b.title = `${n} mati`; });
  return b;
}
function pulse() {
  if (document.activeElement !== $('#every') && live.interval != null) $('#every').value = live.interval / 1000;
  $('#pulse').replaceChildren(h('span.st' + (online ? '.up' : '.down'), {}, online ? 'Live' : 'Terputus, mencoba lagi'), online && live.interval === 0 ? h('span.soft', {}, 'Ping dimatikan') : online && live.lastCheck ? h('span.soft.num', {}, `Dicek ${clock(live.lastCheck)}`) : '');
}
const es = new EventSource('/api/stream');
es.addEventListener('db', e => {
  db = JSON.parse(e.data); online = true;
  render(); pulse();
});
es.addEventListener('live', e => { live = JSON.parse(e.data); online = true; binds.forEach(f => f()); pulse(); });
es.onerror = async () => { online = false; pulse(); const r = await fetch('/api/me').catch(() => null); if (r?.status === 401) location.replace('/login.html'); };

/* ---------- akun ---------- */
fetch('/api/me').then(r => r.json()).then(me => {
  if (!me.login) return;
  const b = $('#account'); b.hidden = false; b.textContent = `Akun: ${me.name}`;
  b.addEventListener('click', () => accountDialog(me));
}).catch(() => {});
const newPw = [['Password baru', 'password', 'Minimal 10 karakter.'], ['Ulangi password baru', 'again']];
const pwFields = () => newPw.map(([t, n, hint]) => field(t, n, '', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }, hint));
const same = d => { if (d.password !== d.again) throw new Error('Kedua password tidak sama'); };
function accountDialog(me) {
  const go = (t, fn) => h('button.btn', { type: 'button', onclick: fn }, t);
  openForm(`Akun ${me.name}`, [h('div.foot', { style: 'margin:0' },
    go('Ganti password', () => openForm('Ganti password', [field('Password sekarang', 'old', '', { type: 'password', required: true, autocomplete: 'current-password' }), ...pwFields()], async d => { same(d); await api('POST', 'me/password', { old: d.old, password: d.password }); })),
    me.admin && go('Kelola pengguna', () => usersDialog(me).catch(e => showError('Daftar pengguna gagal dimuat', e))))],
  async () => { await lockVault().catch(() => {}); await api('POST', 'logout'); location.replace('/login.html'); }, { ok: 'Keluar' });
}
async function usersDialog(me) {
  const r = await fetch('/api/users'); if (!r.ok) throw new Error('Gagal memuat');
  const users = await r.json(), back = () => setTimeout(() => usersDialog(me), 0);
  openForm('Pengguna', [h('div.tablewrap', {}, h('table', {}, h('tbody', {}, users.map(u => h('tr', {}, h('td', {}, h('b', {}, u.name)), h('td', {}, u.admin ? 'Admin' : 'Pengguna'), h('td.r', {}, u.name !== me.name && [
    h('button.btn.sm', { type: 'button', onclick: () => openForm(`Atur ulang password ${u.name}`, pwFields(), async d => { same(d); await api('PUT', 'users/' + u.name, { password: d.password }); back(); }) }, 'Atur ulang password'), ' ',
    h('button.btn.sm.danger', { type: 'button', onclick: () => openForm(`Hapus pengguna ${u.name}?`, [h('p', {}, 'Pengguna ini langsung keluar dan tidak bisa masuk lagi.')], async () => { await api('DELETE', 'users/' + u.name); back(); }, { ok: 'Hapus pengguna' }) }, 'Hapus')])))))),
    h('p.soft.small', {}, 'Semua pengguna bisa melihat dan mengubah data. Hanya admin yang bisa mengatur pengguna.')],
  () => { setTimeout(() => openForm('Tambah pengguna', [field('Nama pengguna', 'name', '', { required: true, autocapitalize: 'none' }), ...pwFields(), h('label.check', {}, h('input', { type: 'checkbox', name: 'admin' }), 'Jadikan admin')], async d => { same(d); await api('POST', 'users', { name: d.name, password: d.password, admin: d.admin === 'on' }); back(); }, { ok: 'Tambah pengguna' }), 0); }, { ok: 'Tambah pengguna' });
}
const themeBtn = $('#theme'), paintTheme = () => { themeBtn.textContent = document.documentElement.dataset.theme === 'dark' ? 'Mode terang' : 'Mode gelap'; };
themeBtn.addEventListener('click', () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; try { localStorage.theme2 = t; } catch {} paintTheme(); });
paintTheme();
$('#every').addEventListener('change', async e => {
  try { await api('PUT', 'interval', { seconds: Number(e.target.value) }); }
  catch (x) { openForm('Pengaturan ping gagal disimpan', [h('p', {}, x.message)], () => {}, { ok: 'Tutup' }); }
  e.target.blur(); pulse();
});
