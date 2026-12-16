#!/bin/sh
# Installs the SORMAS Connector's automatic sender as a systemd service.
# Every 5 minutes it counts the SORMAS cases of the running week or month and
# of the one just ended, and sends the totals that changed to DHIS2.
#
#   sudo DHIS2_URL=<DHIS2 address> sh install.sh     # asks for a DHIS2 access token
#   sudo sh install.sh --remove                       # takes it all out again
#
# Run it from the folder holding these files, on any Linux machine with
# systemd and Node.js 18 or newer that can reach DHIS2 (the DHIS2 server itself
# is fine). It does not need to reach SORMAS: DHIS2 does that.
#
# What it adds:
#   /opt/sormas-autosend/              the sender
#   /etc/sormas-autosend/autosend.env  DHIS2 address and token (readable by the service only)
#   a system user and a systemd service, both named sormas-autosend
#
# Running it again is safe: that is also how to change the token.
set -eu

NAME=sormas-autosend
APP=/opt/$NAME
CONF=/etc/$NAME
ENV=$CONF/autosend.env
UNIT=/etc/systemd/system/$NAME.service
HERE=$(cd "$(dirname "$0")" && pwd)
INTERVAL_MINUTES=${INTERVAL_MINUTES:-5}

say() { printf '%s\n' "$*"; }
stop() { say ""; say "STOPPED: $*"; exit 1; }

[ "$(id -u)" = 0 ] || stop "run this with sudo."

if [ "${1:-}" = "--remove" ]; then
    systemctl disable --now "$NAME" 2>/dev/null || true
    rm -f "$UNIT"
    systemctl daemon-reload
    rm -rf "$APP" "$CONF"
    id "$NAME" >/dev/null 2>&1 && userdel "$NAME"
    say "DONE: the automatic sender is removed. Values it sent stay in DHIS2."
    exit 0
fi

command -v systemctl >/dev/null 2>&1 || stop "systemd is needed."
NODE=$(command -v node || true)
[ -n "$NODE" ] || stop "Node.js 18 or newer is needed. On Ubuntu: sudo apt install nodejs"
"$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' \
    || stop "Node.js 18 or newer is needed; this is $("$NODE" --version)."

[ -n "${DHIS2_URL:-}" ] || stop "give the DHIS2 address: sudo DHIS2_URL=https://example.org/dhis sh install.sh"

TOKEN=${DHIS2_TOKEN:-}
if [ -z "$TOKEN" ] && [ -f "$ENV" ]; then
    TOKEN=$(sed -n 's/^DHIS2_TOKEN=//p' "$ENV")
    [ -n "$TOKEN" ] && say "Keeping the DHIS2 token saved before. To change it: sudo DHIS2_TOKEN=... sh install.sh"
fi
if [ -z "$TOKEN" ]; then
    say "DHIS2 personal access token of the sender's DHIS2 user (it is not shown):"
    stty -echo 2>/dev/null || true
    read -r TOKEN
    stty echo 2>/dev/null || true
    say ""
fi
[ -n "$TOKEN" ] || stop "no token given."

say "Copying the sender to $APP"
rm -rf "$APP"
mkdir -p "$APP"
cp -R "$HERE/autosend" "$HERE/app" "$HERE/package.json" "$APP/"
chmod -R a+rX "$APP"

id "$NAME" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$NAME"
mkdir -p "$CONF"
umask 077
cat > "$ENV.new" <<EOF
DHIS2_URL=$DHIS2_URL
DHIS2_TOKEN=$TOKEN
INTERVAL_MINUTES=$INTERVAL_MINUTES
EOF
chown "$NAME" "$ENV.new"
chmod 600 "$ENV.new"

say "Trying the token and the app's setup (nothing is sent)"
if ! runuser -u "$NAME" -- "$NODE" "$APP/autosend/autosend.mjs" --config "$ENV.new" --check; then
    rm -f "$ENV.new"
    stop "fix the problem above and run this again. The service was not changed."
fi
mv "$ENV.new" "$ENV"

cat > "$UNIT" <<EOF
[Unit]
Description=SORMAS Connector automatic sending
After=network-online.target
Wants=network-online.target

[Service]
User=$NAME
ExecStart=$NODE $APP/autosend/autosend.mjs --config $ENV
Restart=always
RestartSec=60
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$NAME" >/dev/null
systemctl restart "$NAME"

say ""
say "DONE: the automatic sender runs every $INTERVAL_MINUTES minutes."
say "  Its log:     sudo journalctl -u $NAME -n 30"
say "  In the app:  Send data tab, Automatic sending (pause and resume there)"
