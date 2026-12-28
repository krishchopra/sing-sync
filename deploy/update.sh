#!/bin/bash
# Installs the newest version from GitHub, but never while someone is in a room.
set -euo pipefail
REPO=${REPO:-https://github.com/krishchopra/sing-sync.git}
BRANCH=${BRANCH:-main}
ROOT=/opt/sing-sync

latest=$(git ls-remote "$REPO" "refs/heads/$BRANCH" | cut -f1)
[ -n "$latest" ] || { echo "Could not reach the repository" >&2; exit 1; }
current=$(basename "$(readlink "$ROOT/current" 2>/dev/null || echo none)")
[ "$latest" != "$current" ] || exit 0

# A failed build stops here and leaves the running version alone.
next=$ROOT/releases/$latest
if [ ! -f "$next/.built" ]; then
  rm -rf "$next"
  runuser -u singsync -- mkdir -p "$ROOT/releases"
  runuser -u singsync -- git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$next"
  runuser -u singsync -- env HOME="$ROOT" PATH=/usr/local/bin:/usr/bin:/bin bash -c "cd '$next' && npm ci --include=dev --no-audit --no-fund && npm run build && touch .built"
fi

if curl -fsS -m 5 http://localhost/health 2>/dev/null | grep -Eq '"people":[1-9]'; then
  echo "Someone is singing. Trying again later."
  exit 0
fi
ln -sfn "$next" "$ROOT/current"
systemctl restart sing-sync
for _ in $(seq 30); do
  if curl -fsS -m 5 http://localhost/health >/dev/null 2>&1; then
    find "$ROOT/releases" -mindepth 1 -maxdepth 1 ! -name "$latest" ! -name "$current" -exec rm -rf {} +
    echo "Now running $latest"
    exit 0
  fi
  sleep 1
done
echo "The new version did not start" >&2
if [ -d "$ROOT/releases/$current" ]; then
  ln -sfn "$ROOT/releases/$current" "$ROOT/current"
  systemctl restart sing-sync
fi
exit 1
