# Memasang IDN Network Monitor di aaPanel

Nama menu bisa sedikit berbeda antar versi aaPanel.

## 1. Siapkan Node.js
**Website > Node Project > Node version manager**, pasang Node **24** (minimal 22.13).

## 2. Upload
**Files**, buka `/www/wwwroot`, buat folder `idn-monitor`, upload `idn-monitor.tar.gz` ke dalamnya, lalu ekstrak (Unzip) di folder itu.
Setelah selesai, hapus file `idn-monitor.tar.gz` dari server.

## 3. Jalankan persiapan
Buka **Terminal** di aaPanel:

    cd /www/wwwroot/idn-monitor
    bash aapanel-setup.sh

Skrip membuat folder data di `/www/idn-monitor-data` (di luar folder web), meminta nama dan password admin pertama,
lalu menampilkan isian untuk langkah 4.

## 4. Tambah Node Project
**Website > Node Project > Add Node project**, isi sesuai yang ditampilkan skrip: path, start command `start` (atau start file `server.js`), port `4100`, user `www`, Node 24.
Isi domain, misalnya `monitor.kantor.com`.

## 5. Pasang SSL (wajib)
Buka project itu, menu **SSL**, pasang sertifikat (Let's Encrypt atau sertifikat kantor), lalu nyalakan **Force HTTPS**.
Login sengaja ditolak kalau alamatnya masih `http://`.

Domain harus mengarah ke server ini. Let's Encrypt lewat verifikasi file butuh server yang bisa dijangkau dari internet;
untuk server internal, pakai verifikasi DNS atau sertifikat kantor.

### Tanpa domain (lewat IP)
Lewati domain dan SSL di Node Project, lalu jalankan di Terminal:

    bash aapanel-https-ip.sh

Aplikasi dibuka di `https://IP-SERVER:8443`. Browser memberi peringatan karena sertifikatnya buatan server sendiri;
cocokkan sidik jarinya dengan yang ditampilkan skrip. Buka port 8443/TCP di **Security**.
Pilihan: `IP=10.0.0.5 HTTPS_PORT=9443 ALLOW="10.0.0.0/24" bash aapanel-https-ip.sh`

## 6. Batasi akses
- Jangan buka port 4100 di firewall. Aplikasi hanya mendengar di 127.0.0.1 dan dibuka lewat Nginx.
- Kalau hanya untuk tim IT, batasi domain ini ke IP kantor atau VPN.

## Kalau bermasalah
| Gejala | Yang dicek |
|---|---|
| 502 Bad Gateway | Project belum jalan, atau port di aaPanel beda dengan `PORT` di file `.env`. Lihat log project. |
| Tampilan polos tanpa warna | Di konfigurasi Nginx domain ini, hapus blok `location` untuk file statis (`js`, `css`, gambar) supaya semuanya diteruskan ke aplikasi. |
| "Terputus, mencoba lagi" | Pastikan `proxy_buffering off;` dan tidak ada cache proxy untuk domain ini. |
| Semua server terlihat mati | Server aaPanel harus bisa menjangkau jaringan server dan VM. Coba `runuser -u www -- ping -c 1 <IP>`. |

## Backup dan pembaruan
Backup, dari folder aplikasi (ganti path node sesuai yang ditampilkan skrip):

    runuser -u www -- node manage.js backup /www/idn-monitor-data/backup-$(date +%F).db

Memperbarui: ekstrak paket baru di folder yang sama, jalankan lagi `bash aapanel-setup.sh`, lalu Restart project.
Data, pengguna, dan pengaturan tidak berubah.
