'use strict';
/* ---------- halaman IP address ---------- */
const isIp = s => /^\d{1,3}(\.\d{1,3}){3}$/.test(s || '') && s.split('.').every(x => +x <= 255);
const ipNum = s => s.split('.').reduce((a, x) => a * 256 + +x, 0);
const ipText = n => [24, 16, 8, 0].map(b => Math.floor(n / 2 ** b) % 256).join('.');
// "192.168.70.0/24" -> alamat pertama dan terakhir; null bila bukan subnet yang bisa dihitung.
function parseSubnet(s) {
  const m = String(s || '').trim().match(/^([\d.]+)\s*\/\s*(\d+)$/);
  if (!m || !isIp(m[1]) || +m[2] < 16 || +m[2] > 30) return null;
  const size = 2 ** (32 - m[2]), net = Math.floor(ipNum(m[1]) / size) * size;
  return { net, last: net + size - 1, hosts: size - 2 };
}
const subnets = () => db.vlans.map(v => ({ v, ...parseSubnet(v.subnet) })).filter(x => x.net != null);

// Semua IP yang tercatat: server, VM, switch, isian port, dan IP yang dicatat manual.
function ipEntries() {
  const out = [];
  const add = (ip, e) => { if (isIp(ip) && !ip.startsWith('127.')) out.push({ from: ipNum(ip), to: ipNum(ip), note: '', where: '', ...e }); };
  db.switches.forEach(s => add(s.ip, { name: swLabel(s), kind: 'Switch', open: () => goPort(s) }));
  db.servers.forEach(s => {
    add(s.ip, { name: s.name, kind: 'Server', sample: s.sample, where: portsOf(s.id).map(x => `${swLabel(x.sw)} port ${x.n}`).join(', '), open: () => detail(s) });
    s.vms.forEach(v => add(v.ip, { name: v.name, kind: 'VM', sample: s.sample, where: `Di ${s.name}`, open: () => detail(s, v.ip) }));
  });
  db.switches.forEach(sw => Object.entries(sw.ports).forEach(([n, p]) => {
    const s = serverById(p.serverId);
    if (s && s.ip === p.ip) return; // sudah tercatat lewat servernya
    add(p.ip, { name: p.device || s?.name || `${swLabel(sw)} port ${n}`, kind: 'Perangkat', note: p.note, where: `${swLabel(sw)} port ${n}`, open: () => goPort(sw, +n) });
  }));
  db.reserved.forEach(r => out.push({ from: ipNum(r.from), to: ipNum(r.to), name: r.name, kind: 'Dicatat', note: r.note, where: '', open: () => editReserved(r) }));
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}
function ipLookup() {
  const list = ipEntries(), one = new Map(), ranges = list.filter(e => e.to > e.from);
  list.filter(e => e.to === e.from).forEach(e => one.set(e.from, [...(one.get(e.from) || []), e]));
  const at = n => [...(one.get(n) || []), ...ranges.filter(r => r.from <= n && n <= r.to)];
  // Dobel: satu IP dipakai dua nama berbeda. Rentang seperti DHCP tidak dihitung.
  const dup = n => new Set((one.get(n) || []).map(e => e.name.toLowerCase())).size > 1;
  return { list, at, dup };
}
// Alamat pertama dan terakhir tidak disarankan karena biasanya dipakai gateway.
function nextFree(sub, look = ipLookup()) {
  for (let n = sub.net + 2; n < sub.last - 1; n++) if (!look.at(n).length) return ipText(n);
  return null;
}

function editReserved(r) {
  openForm(`Ubah catatan IP ${r.from}`, [
    field('Nama', 'name', r.name, { required: true }),
    h('div.two', {}, field('IP', 'from', r.from, { required: true }), field('Sampai IP', 'to', r.to === r.from ? '' : r.to, {}, 'Isi hanya untuk rentang.')),
    field('Catatan', 'note', r.note),
  ], d => api('PUT', 'reserved/' + r.id, d), { del: () => openForm(`Hapus catatan ${r.name}?`, [h('p', {}, `${r.from}${r.to === r.from ? '' : ' sampai ' + r.to} kembali dianggap kosong.`)], () => api('DELETE', 'reserved/' + r.id), { ok: 'Hapus catatan' }) });
}
function useIp(ip, vlan) {
  const port = h('select', { name: 'port' }, h('option', { value: '' }, 'Tidak dicatat di port'), db.switches.map(sw =>
    h('optgroup', { label: swLabel(sw) }, Object.entries(sw.ports).filter(([, p]) => isEmpty(p)).map(([n]) => h('option', { value: `${sw.id}:${n}` }, `${swLabel(sw)} port ${n}`)))));
  openForm(ip ? `Pakai IP ${ip}` : 'Catat IP', [
    field('Nama perangkat', 'name', '', { required: true, placeholder: 'Printer lantai 2, Gateway, DHCP' }),
    h('div.two', {}, field('IP', 'from', ip, { required: true, placeholder: '192.168.70.25' }), field('Sampai IP', 'to', '', {}, 'Isi hanya untuk rentang, misalnya DHCP.')),
    h('label.f', {}, 'Port switch', port, h('small', {}, 'Hanya port yang masih kosong.')),
    field('Catatan', 'note', ''),
  ], d => {
    if (!d.port) return api('POST', 'reserved', d);
    if (d.to.trim() && d.to.trim() !== d.from.trim()) throw new Error('Satu port hanya bisa diisi satu IP. Kosongkan "Sampai IP" atau pilihan port.');
    const i = d.port.lastIndexOf(':'), s = db.servers.find(x => x.name.toLowerCase() === d.name.trim().toLowerCase());
    return api('PUT', 'ports', { switchId: d.port.slice(0, i), ports: [+d.port.slice(i + 1)], status: 'up', vlan, ip: d.from, serverId: s?.id || null, device: s ? '' : d.name, note: d.note });
  });
}

function ipGrid(sub, look) {
  // Subnet lebih besar dari /24 ditampilkan per 256 alamat.
  const blocks = Math.max(1, (sub.last - sub.net + 1) / 256);
  if (ui.ipBlock >= blocks) ui.ipBlock = 0;
  const start = sub.net + ui.ipBlock * 256, end = Math.min(sub.last, start + 255);
  const pick = blocks > 1 && h('select.search', { 'aria-label': 'Bagian subnet', onchange: e => { ui.ipBlock = +e.target.value; render(); } },
    Array.from({ length: blocks }, (_, i) => h('option', { value: i }, `${ipText(sub.net + i * 256)} - ${ipText(sub.net + i * 256 + 255)}`)));
  if (pick) pick.value = ui.ipBlock;
  const cells = [];
  for (let n = start; n <= end; n++) {
    if (n === sub.net || n === sub.last) continue;
    const e = look.at(n), ip = ipText(n), dup = look.dup(n);
    const info = e.length ? `${ip}${dup ? ' (dobel)' : ''}\n${e.map(x => x.name).join('\n')}` : `${ip}\nKosong, klik untuk memakai`;
    cells.push(h('button.ipc' + (dup ? '.dup' : e.length ? '.used' : ''), {
      type: 'button', 'aria-label': info.replace(/\n/g, ', '),
      onclick: ev => !e.length ? useIp(ip, sub.v.id) : e.length === 1 ? e[0].open() : openMenu(ev, ip, e.map(x => [x.name, x.open])),
      onpointermove: ev => showTip(info, ev.clientX, ev.clientY), onpointerleave: hideTip,
    }, String(n % 256)));
  }
  return [pick && h('div.bar', {}, pick), h('div.ipgrid', {}, cells)];
}
function viewIp() {
  const look = ipLookup(), subs = subnets();
  let sub = subs.find(s => s.v.id === ui.ipNet);
  if (!sub && ui.ipNet !== 'all') sub = subs[0];
  const count = s => { const set = new Set(); look.list.forEach(e => { for (let n = Math.max(e.from, s.net + 1); n <= Math.min(e.to, s.last - 1); n++) set.add(n); }); return set.size; };
  const go = id => { ui.ipNet = id; ui.ipBlock = 0; render(); };
  const tab = (on, id, title, line, info) => h('button.net', { type: 'button', 'aria-pressed': String(on), onclick: () => go(id) }, h('b.num', {}, title), h('span', {}, line), h('span.num', {}, info));
  const bad = db.vlans.filter(v => v.subnet && !parseSubnet(v.subnet));

  const rows = look.list.filter(e => !sub || (e.to >= sub.net && e.from <= sub.last)), body = h('tbody'), none = h('p.empty', {}), table = h('table', {}, h('thead', {}, h('tr', {}, ['IP address', 'Nama', 'Jenis', 'Lokasi', 'Catatan'].map(t => h('th', {}, t)))), body);
  const search = h('input.search', { type: 'search', placeholder: 'Cari IP atau nama', 'aria-label': 'Cari IP', value: ui.ipQ });
  const paint = () => {
    const q = ui.ipQ.trim().toLowerCase(), hit = rows.filter(e => !q || [ipText(e.from), ipText(e.to), e.name, e.kind, e.where, e.note].some(t => t.toLowerCase().includes(q)) || (isIp(q) && e.from <= ipNum(q) && ipNum(q) <= e.to));
    body.replaceChildren(...hit.map(e => h('tr', {},
      h('td.num', {}, h('b', {}, ipText(e.from) + (e.to > e.from ? ' - ' + ipText(e.to) : '')), e.from === e.to && look.dup(e.from) && [' ', h('span.tag.dup', {}, 'dobel')]),
      h('td', {}, h('button.linkish', { type: 'button', onclick: e.open }, e.name), ' ', tag(e)), h('td', {}, e.kind), h('td.wrap', {}, e.where || '-'), h('td.wrap', {}, e.note || '-'))));
    table.hidden = !hit.length; none.hidden = !!hit.length;
    none.textContent = isIp(q) && !look.at(ipNum(q)).length ? `${q} kosong, belum dicatat di aplikasi ini.` : !rows.length ? 'Belum ada IP yang tercatat di sini.' : `Tidak ada catatan untuk "${ui.ipQ.trim()}".`;
  };
  search.addEventListener('input', () => { ui.ipQ = search.value; paint(); }); paint();

  const free = sub && nextFree(sub, look), used = sub && count(sub);
  return [
    h('div.bar', {}, h('h1.big', {}, 'IP Address'), h('span.end'), h('button.btn', { type: 'button', onclick: editVlans }, 'Atur subnet'), h('button.btn.main', { type: 'button', onclick: () => useIp('', null) }, 'Catat IP')),
    h('div.nets', {}, subs.map(s => { const u = s === sub ? used : count(s); return tab(s === sub, s.v.id, s.v.subnet, `VLAN ${s.v.id}${s.v.name ? ', ' + s.v.name : ''}`, `${s.hosts - u} kosong, ${u} terpakai`); }),
      tab(!sub, 'all', 'Semua IP', 'Termasuk di luar subnet', `${look.list.length} catatan`)),
    !subs.length && h('p.warn', { style: 'margin-bottom:18px' }, 'Supaya IP kosong bisa dihitung, isi subnet VLAN dulu lewat "Atur subnet", misalnya 192.168.70.0/24.'),
    bad.length > 0 && h('p.warn', { style: 'margin-bottom:18px' }, `Subnet VLAN ${bad.map(v => `${v.id} (${v.subnet})`).join(', ')} belum bisa dibaca. Tulis seperti 192.168.70.0/24, dari /16 sampai /30.`),
    sub && h('div.panel', {}, h('div.phead', {},
      h('div.legend', {}, h('span', {}, h('i.box'), 'Kosong'), h('span', {}, h('i.box.used'), 'Terpakai'), rows.some(e => look.dup(e.from)) && h('span', {}, h('i.box.dup'), 'Dobel')),
      free ? h('div.nextip', {}, h('span', {}, 'IP kosong berikutnya ', h('b.num', {}, free)), h('button.btn.main.sm', { type: 'button', onclick: () => useIp(free, sub.v.id) }, 'Pakai IP ini')) : h('span.soft', {}, 'Tidak ada IP kosong yang bisa disarankan.')),
      ipGrid(sub, look), h('p.soft.small', { style: 'margin-top:12px' }, 'Kosong berarti belum dicatat di aplikasi ini. Pastikan IP-nya memang tidak dipakai sebelum dipasang.')),
    h('section', {}, h('div.bar', { style: 'margin-bottom:12px' }, h('h2', { style: 'font-size:19px' }, sub ? 'IP terpakai' : 'Semua IP tercatat'), h('span.end'), search), h('div.tablewrap', {}, table, none)),
  ].filter(Boolean);
}
