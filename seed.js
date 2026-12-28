// Data awal. Status port disalin dari tabel Excel; semua yang ber-"sample: true" hanya contoh.
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

function ports(up, mark = []) {
  return Object.fromEntries(range(1, 48).map(n => [n, {
    status: mark.includes(n) ? 'mark' : up.includes(n) ? 'up' : 'idle',
    vlan: null, serverId: null, device: '', note: '',
  }]));
}

module.exports = () => {
  const sw = (id, name, unit, model, p) => ({ id, name, unit, model, ip: '', size: 48, ports: p });
  const switches = [
    sw('core-01', 'IDN-CORE-01', null, '', ports([2, ...range(23, 32), ...range(34, 48)])),
    sw('access-01-1', 'IDN-ACCESS-01', 1, 'C9300', ports(range(1, 48))),
    sw('access-01-2', 'IDN-ACCESS-01', 2, 'C9300', ports(range(1, 48))),
    sw('access-01-3', 'IDN-ACCESS-01', 3, 'C9300 (Hak Milik KUFPEC)', ports(range(1, 48))),
    sw('access-02', 'IDN-ACCESS-02', null, 'C3850 X', ports([...range(1, 14), 16, 17], [25, 48])),
  ];
  const map = (list, vlan, serverId) => list.forEach(n => Object.assign(switches[0].ports[n], { vlan, serverId, sample: true }));
  map([23, 24], 10, 'contoh-1');
  map([25, 26], 10, 'contoh-2');
  map([27], 20, 'contoh-3');

  // 192.0.2.0/24 adalah blok khusus dokumentasi, bukan alamat sungguhan.
  const vm = (name, ip, os, role) => ({ name, ip, os, role });
  return {
    switches,
    vlans: [
      { id: 10, name: 'Server (contoh)', subnet: '192.0.2.0/25', sample: true },
      { id: 20, name: 'Backup (contoh)', subnet: '192.0.2.128/25', sample: true },
    ],
    servers: [
      { id: 'lokal', name: 'Komputer monitoring ini', ip: '127.0.0.1', role: 'Menjalankan aplikasi ini', os: '', location: '', services: [], vms: [] },
      { id: 'contoh-1', sample: true, name: 'SRV-CONTOH-01', ip: '192.0.2.11', role: 'Host virtualisasi', os: 'VMware ESXi', location: 'Rack A', services: [443], vms: [
        vm('VM-AD', '192.0.2.21', 'Windows Server', 'Domain Controller'),
        vm('VM-FILE', '192.0.2.22', 'Windows Server', 'File server'),
        vm('VM-WEB', '192.0.2.23', 'Ubuntu', 'Web aplikasi'),
      ] },
      { id: 'contoh-2', sample: true, name: 'SRV-CONTOH-02', ip: '192.0.2.12', role: 'Host virtualisasi', os: 'VMware ESXi', location: 'Rack A', services: [443], vms: [
        vm('VM-DB', '192.0.2.31', 'Windows Server', 'Database SQL'),
        vm('VM-PRINT', '192.0.2.32', 'Windows Server', 'Print server'),
      ] },
      { id: 'contoh-3', sample: true, name: 'NAS-CONTOH-01', ip: '192.0.2.140', role: 'Penyimpanan backup', os: '', location: 'Rack B', services: [], vms: [] },
    ],
  };
};
