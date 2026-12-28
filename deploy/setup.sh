#!/bin/bash
# Sets up a fresh Ubuntu 24.04 server: the app on port 80, and a call relay on 3478 and 443.
# deploy/aws.yaml runs this on first boot. Needs PUBLIC_IP and PRIVATE_IP. Safe to run again.
set -euo pipefail
: "${PUBLIC_IP:?}" "${PRIVATE_IP:?}"
export DEBIAN_FRONTEND=noninteractive
HERE=$(cd "$(dirname "$0")" && pwd)

apt-get update -q
apt-get install -yq git curl ca-certificates xz-utils openssl coturn

# Node 22, checked against its published checksum.
if ! /usr/local/bin/node --version 2>/dev/null | grep -q '^v22'; then
  arch=$(uname -m | sed 's/aarch64/arm64/; s/x86_64/x64/')
  dist=https://nodejs.org/dist/latest-v22.x
  tmp=$(mktemp -d)
  curl -fsSL --retry 5 "$dist/SHASUMS256.txt" -o "$tmp/sums"
  file=$(grep -o "node-v22[0-9.]*-linux-$arch.tar.xz" "$tmp/sums")
  curl -fsSL --retry 5 "$dist/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" sums | sha256sum -c -)
  tar -xJf "$tmp/$file" -C /usr/local --strip-components=1
  rm -rf "$tmp"
fi

id singsync >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/sing-sync singsync

# The secret is made here and never leaves this server.
umask 077
mkdir -p /etc/sing-sync
[ -s /etc/sing-sync/turn-secret ] || openssl rand -hex 32 > /etc/sing-sync/turn-secret
secret=$(cat /etc/sing-sync/turn-secret)
cat > /etc/sing-sync/env <<EOF
PORT=80
TURN_HOST=$PUBLIC_IP
TURN_SECRET=$secret
EOF

cat > /etc/turnserver.conf <<EOF
listening-port=3478
aux-server=$PRIVATE_IP:443
listening-ip=$PRIVATE_IP
relay-ip=$PRIVATE_IP
external-ip=$PUBLIC_IP/$PRIVATE_IP
min-port=49152
max-port=65535
realm=sing-sync
use-auth-secret
static-auth-secret=$secret
fingerprint
no-tls
no-dtls
no-cli
no-multicast-peers
no-tcp-relay
# Keep the relay away from private networks and the server's own metadata.
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
# Two people whose calls both need the relay meet on this address.
allowed-peer-ip=$PRIVATE_IP
user-quota=40
total-quota=200
syslog
EOF
chown root:turnserver /etc/turnserver.conf
chmod 640 /etc/turnserver.conf
umask 022

mkdir -p /etc/systemd/system/coturn.service.d
cat > /etc/systemd/system/coturn.service.d/port-443.conf <<EOF
[Service]
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
EOF

cat > /etc/systemd/system/sing-sync.service <<EOF
[Unit]
Description=sing-sync
After=network-online.target
Wants=network-online.target

[Service]
User=singsync
WorkingDirectory=/opt/sing-sync/current
EnvironmentFile=/etc/sing-sync/env
Environment=NODE_ENV=production
ExecStart=/usr/local/bin/node --import tsx server/index.ts
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=full
PrivateTmp=yes
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

install -m 755 "$HERE/update.sh" /usr/local/bin/sing-sync-update
cat > /etc/systemd/system/sing-sync-update.service <<EOF
[Unit]
Description=Fetch the latest sing-sync

[Service]
Type=oneshot
ExecStart=/usr/local/bin/sing-sync-update
EOF
cat > /etc/systemd/system/sing-sync-update.timer <<EOF
[Unit]
Description=Look for a new sing-sync every 5 minutes

[Timer]
OnBootSec=5min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable coturn sing-sync
systemctl restart coturn
/usr/local/bin/sing-sync-update
systemctl enable --now sing-sync-update.timer
systemctl is-active coturn sing-sync
