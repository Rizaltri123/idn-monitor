#!/usr/bin/env bash
# Buka aplikasi lewat https://IP-SERVER:8443 tanpa domain. Jalankan sebagai root: bash aapanel-https-ip.sh
# Pilihan: IP=10.0.0.5 HTTPS_PORT=8443 ALLOW="10.0.0.0/24 10.1.0.7"
set -euo pipefail
cd "$(dirname "$0")"
NGINX="${NGINX:-/www/server/nginx/sbin/nginx}"; VHOST="${VHOST:-/www/server/panel/vhost/nginx}"; CERT="${CERT:-/www/idn-monitor-cert}"
HTTPS_PORT="${HTTPS_PORT:-8443}"; CONF="$VHOST/idn-monitor-ip.conf"
die() { echo "GAGAL: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "jalankan sebagai root"
[ -x "$NGINX" ] || die "Nginx aaPanel tidak ditemukan. Pasang Nginx lewat App Store aaPanel"
[ -d "$VHOST" ] || die "folder $VHOST tidak ada"
[ -f .env ] || die ".env belum ada. Jalankan dulu: bash aapanel-setup.sh"
APP="$(sed -n 's/^PORT=//p' .env)"
IP="${IP:-$(hostname -I | awk '{print $1}')}"
[[ "$IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || die "IP server tidak dikenali. Tulis sendiri: IP=10.0.0.5 bash aapanel-https-ip.sh"
[[ "$HTTPS_PORT" =~ ^[0-9]+$ ]] || die "HTTPS_PORT harus angka"

if [ -z "${ALLOW:-}" ]; then
  if [[ "$IP" =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.) ]]; then ALLOW="10.0.0.0/8 172.16.0.0/12 192.168.0.0/16"
  else die "$IP adalah IP publik. Aplikasi ini menyimpan password server, jadi sebutkan IP yang boleh masuk: ALLOW=\"IP-KANTOR\" bash aapanel-https-ip.sh"; fi
fi
RULES=""; for a in $ALLOW; do [[ "$a" =~ ^[0-9.]+(/[0-9]+)?$ ]] || die "ALLOW tidak valid: $a"; RULES+="    allow $a;"$'\n'; done

if [ ! -f "$CONF" ] && ss -Hltn "sport = :$HTTPS_PORT" | grep -q .; then die "port $HTTPS_PORT sudah dipakai. Coba: HTTPS_PORT=9443 bash aapanel-https-ip.sh"; fi

install -d -m 700 "$CERT"
if [ ! -f "$CERT/cert.pem" ] || ! openssl x509 -in "$CERT/cert.pem" -noout -checkip "$IP" | grep -q 'does match'; then
  (umask 077; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 825 -subj "/CN=IDN Network Monitor" -addext "subjectAltName=IP:$IP" -addext "extendedKeyUsage=serverAuth" -keyout "$CERT/key.pem" -out "$CERT/cert.pem" 2>/dev/null) || die "sertifikat gagal dibuat"
fi

OLD=""; if [ -f "$CONF" ]; then OLD="$(mktemp)"; cp "$CONF" "$OLD"; fi
cat > "$CONF" <<N
server {
    listen $HTTPS_PORT ssl;
    server_name $IP;
    ssl_certificate $CERT/cert.pem;
    ssl_certificate_key $CERT/key.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    error_page 497 https://\$host:$HTTPS_PORT\$request_uri;
    client_max_body_size 2m;
$RULES    deny all;
    location / {
        proxy_pass http://127.0.0.1:$APP;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 1h;
    }
}
N
if ! OUT="$("$NGINX" -t 2>&1)"; then
  if [ -n "$OLD" ]; then cp "$OLD" "$CONF"; else rm -f "$CONF"; fi
  echo "$OUT" >&2; die "konfigurasi Nginx ditolak dan sudah dikembalikan seperti semula"
fi
"$NGINX" -s reload; sleep 1
CODE="$(curl -sk -o /dev/null -m 5 -w '%{http_code}' "https://$IP:$HTTPS_PORT/login.html" || true)"
echo; echo "Alamat   : https://$IP:$HTTPS_PORT"
echo "Boleh dari: $ALLOW"
echo "Sidik jari: $(openssl x509 -in "$CERT/cert.pem" -noout -fingerprint -sha256 | cut -d= -f2)"
case "$CODE" in 200) echo "Tes      : berhasil";; 403) echo "Tes      : Nginx jalan (server sendiri tidak ada di daftar ALLOW, ini wajar)";; 502) echo "Tes      : 502, aplikasinya belum jalan di port $APP. Klik Start di Node Project";; *) echo "Tes      : belum berhasil (kode $CODE)";; esac
echo "Buka port $HTTPS_PORT/TCP di aaPanel > Security. Port $APP jangan dibuka."
