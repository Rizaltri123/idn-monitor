#!/usr/bin/env bash
# Persiapan di aaPanel. Jalankan sebagai root dari folder aplikasi: bash aapanel-setup.sh
# Port lain: PORT=4200 bash aapanel-setup.sh
set -euo pipefail
cd "$(dirname "$0")"
DATA="${DATA:-/www/idn-monitor-data}"; RUN="${RUN:-www}"
die() { echo "GAGAL: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "jalankan sebagai root (terminal aaPanel, atau pakai sudo)"
id "$RUN" >/dev/null 2>&1 || die "pengguna '$RUN' tidak ada. Pastikan ini server aaPanel"
command -v ping >/dev/null || die "perintah ping belum ada. Ubuntu/Debian: apt install iputils-ping. CentOS/Alma: dnf install iputils"

ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' 2>/dev/null; }
if [ -z "${NODE:-}" ]; then
  for n in $(ls -d /www/server/nodejs/*/bin/node 2>/dev/null | sort -rV) "$(command -v node || true)"; do
    if [ -n "$n" ] && ok "$n"; then NODE="$n"; break; fi
  done
fi
[ -n "${NODE:-}" ] && ok "$NODE" || die "Node.js 22.13+ tidak ditemukan. Pasang versi 24 lewat aaPanel: Website > Node Project > Node version manager"
runuser -u "$RUN" -- "$NODE" -v >/dev/null || die "pengguna '$RUN' tidak bisa menjalankan $NODE"

install -d -m 700 -o "$RUN" -g "$RUN" "$DATA"
if [ ! -f .env ]; then
  PORT="${PORT:-4100}"
  if command -v ss >/dev/null && ss -Hltn "sport = :$PORT" | grep -q .; then die "port $PORT sudah dipakai. Coba: PORT=4200 bash aapanel-setup.sh"; fi
  printf 'PROXY=1\nHOST=127.0.0.1\nPORT=%s\nDATA_FILE=%s/network.db\n' "$PORT" "$DATA" > .env
fi
chown root:"$RUN" .env; chmod 640 .env
PORT="$(sed -n 's/^PORT=//p' .env)"; DB="$(sed -n 's/^DATA_FILE=//p' .env)"

# Data awal dipindah keluar dari folder web, dan hanya dipakai saat pemasangan pertama.
if [ -f data-awal.db ]; then
  if [ ! -f "$DB" ]; then install -m 600 -o "$RUN" -g "$RUN" data-awal.db "$DB"; echo "Data awal disalin."; fi
  rm -f data-awal.db
fi
run() { runuser -u "$RUN" -- "$NODE" --disable-warning=ExperimentalWarning manage.js "$@"; }
USERS="$(run users)"
if [ -z "$USERS" ]; then
  echo; echo "Buat admin pertama."; read -rp "Nama pengguna: " ADMIN
  run add-user "$ADMIN" --admin || die "admin belum dibuat. Jalankan lagi skrip ini."
fi
cat <<T

Siap. Isi ini di aaPanel, Website > Node Project > Add:
  Path          : $(pwd)
  Start command : start   (dari package.json)
  Port          : $PORT
  Run user      : $RUN
  Node version  : $("$NODE" -v)

Perintah admin (dari folder ini):
  runuser -u $RUN -- $NODE manage.js add-user <nama>
  runuser -u $RUN -- $NODE manage.js reset-password <nama>
T
