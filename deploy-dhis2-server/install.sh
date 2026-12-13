#!/bin/sh
# Connects the SORMAS Connector app on this DHIS2 server to SORMAS.
#
#   sudo sh install.sh [nginx site file]
#
# Run it on the DHIS2 server, from the folder holding these files. It asks for
# the SORMAS service account and tries it before changing anything. Running it
# again is safe: that is also how to change the SORMAS password.
#
# What it adds:
#   /opt/sormas-connector/        the connector service
#   /etc/sormas-connector/        its settings and the SORMAS login (root only)
#   a systemd service             sormas-connector, on 127.0.0.1:8095
#   one "include" line            in the nginx site file, after backing that up
#
# If nginx runs in an LXD container on this server (as dhis2-server-tools sets
# it up), the script finds that container and does all of this inside it.
#
# To remove it all:  sudo sh install.sh --remove
set -eu

SORMAS_URL=${SORMAS_URL:-http://192.168.0.106}
DHIS2_URL=${DHIS2_URL:-https://blessingmusic.online/dhis}
DHIS2_CONNECT=${DHIS2_CONNECT-127.0.0.1:443}
LISTEN=127.0.0.1:8095

APP=/opt/sormas-connector
CONF=/etc/sormas-connector
UNIT=/etc/systemd/system/sormas-connector.service
LINE="include $CONF/nginx.conf;"
HERE=$(cd "$(dirname "$0")" && pwd)
CONTEXT=/${DHIS2_URL#*://*/}

say() { printf '%s\n' "$*"; }
stop() { say ""; say "STOPPED: $*"; say "The nginx site file is as it was, so DHIS2 is not affected."; exit 1; }

[ "$(id -u)" = 0 ] || stop "run this with sudo."

# --- nginx in an LXD container: carry on inside it ----------------------------
if ! command -v nginx >/dev/null 2>&1; then
    command -v lxc >/dev/null 2>&1 || stop "nginx was not found on this server, and neither was LXD."
    INSIDE=
    for c in $(lxc list -c n -f csv status=running </dev/null); do
        if lxc exec "$c" -- sh -c "command -v nginx && grep -RqE '^[[:space:]]*location[^{#]*$CONTEXT' /etc/nginx" </dev/null >/dev/null 2>&1; then
            INSIDE="$INSIDE $c"
        fi
    done
    INSIDE=${INSIDE# }
    [ -n "$INSIDE" ] || stop "no running LXD container has nginx with a location for $CONTEXT."
    case $INSIDE in *" "*) stop "several LXD containers have nginx with a location for $CONTEXT: $INSIDE" ;; esac
    say "nginx runs in the LXD container '$INSIDE'. Working inside it."
    THERE=/root/sormas-connector-setup
    lxc exec "$INSIDE" -- mkdir -p "$THERE" </dev/null
    for f in install.sh sormas_connector_service.py; do
        lxc exec "$INSIDE" -- sh -c "cat > $THERE/$f" < "$HERE/$f"
    done
    exec lxc exec "$INSIDE" --env SORMAS_URL="$SORMAS_URL" --env DHIS2_URL="$DHIS2_URL" \
        --env DHIS2_CONNECT="$DHIS2_CONNECT" -- sh "$THERE/install.sh" "$@"
fi

for c in systemctl python3; do
    command -v $c >/dev/null 2>&1 || stop "$c was not found next to nginx."
done
python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))' || stop "Python 3.8 or newer is needed."
nginx -t >/dev/null 2>&1 || stop "nginx already reports a problem. See it with: sudo nginx -t"

# The HTTP status of a plain GET, 000 if there is no answer:  status URL [host:port to connect to]
status() {
    python3 - "$1" "${2:-}" <<'EOF'
import http.client, socket, ssl, sys
from urllib.parse import urlsplit
url, connect = urlsplit(sys.argv[1]), sys.argv[2]
secure = url.scheme == "https"
port = url.port or (443 if secure else 80)
host, _, to_port = (connect or f"{url.hostname}:{port}").partition(":")
try:
    sock = socket.create_connection((host, int(to_port or port)), timeout=20)
    if secure:
        context = ssl.create_default_context()
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        sock = context.wrap_socket(sock, server_hostname=url.hostname)
    conn = http.client.HTTPConnection(url.hostname, port)
    conn.sock = sock
    conn.request("GET", url.path, headers={"Host": url.netloc})
    print(conn.getresponse().status)
except (OSError, http.client.HTTPException):
    print("000")
EOF
}

with_line() { grep -RlF "$LINE" /etc/nginx 2>/dev/null | while read -r f; do readlink -f "$f"; done | sort -u; }

if [ "${1:-}" = --remove ]; then
    for f in $(with_line); do
        cp -p "$f" "/root/$(basename "$f").before-removal.$(date +%Y%m%d%H%M%S)"
        grep -vF "$LINE" "$f" > "$f.tmp" || true
        cat "$f.tmp" > "$f"
        rm -f "$f.tmp"
    done
    nginx -t && nginx -s reload
    systemctl disable --now sormas-connector >/dev/null 2>&1 || true
    rm -rf "$APP" "$CONF" "$UNIT"
    systemctl daemon-reload
    say "Removed. Backups of the nginx files are in /root."
    exit 0
fi

# --- Which nginx file serves DHIS2? ------------------------------------------
SITE=$(with_line)
if [ -z "$SITE" ]; then
    SITE=${1:-$(for d in /etc/nginx/sites-enabled /etc/nginx/conf.d; do
        [ -d "$d" ] || continue
        grep -RlE "^[[:space:]]*location[^{#]*$CONTEXT" "$d" 2>/dev/null || true
    done | while read -r f; do readlink -f "$f"; done | sort -u)}
fi
[ -n "$SITE" ] || stop "no nginx site file has a location for $CONTEXT. Give the file yourself: sudo sh install.sh /path/to/file"
[ "$(printf '%s\n' "$SITE" | wc -l)" -eq 1 ] || stop "several nginx files have a location for $CONTEXT:
$SITE
Give the right one: sudo sh install.sh /path/to/file"
[ -f "$SITE" ] || stop "$SITE is not a file."
say "DHIS2:  $DHIS2_URL  (nginx file $SITE)"
say "SORMAS: $SORMAS_URL"

# --- The SORMAS account, tried before anything is changed --------------------
printf 'SORMAS service username: '
read -r SUSER
printf 'SORMAS password (not shown): '
trap 'stty echo 2>/dev/null || true' EXIT
trap 'exit 1' INT TERM
stty -echo 2>/dev/null || true
read -r SPASS
stty echo 2>/dev/null || true
say ""
SORMAS_BASIC_AUTH=$(printf '%s:%s' "$SUSER" "$SPASS" | base64 | tr -d '\n')
SPASS=
export SORMAS_URL SORMAS_BASIC_AUTH DHIS2_URL DHIS2_CONNECT LISTEN
say "Checking both servers..."
python3 -B "$HERE/sormas_connector_service.py" --check || stop "see the problem above."

# --- The service -------------------------------------------------------------
id sormas-connector >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin sormas-connector
mkdir -p "$APP" "$CONF"
chmod 755 "$APP"
chmod 700 "$CONF"
install -m 644 "$HERE/sormas_connector_service.py" "$APP/"
(
    umask 077
    cat > "$CONF/service.env" <<EOF
SORMAS_URL=$SORMAS_URL
SORMAS_BASIC_AUTH=$SORMAS_BASIC_AUTH
DHIS2_URL=$DHIS2_URL
DHIS2_CONNECT=$DHIS2_CONNECT
LISTEN=$LISTEN
EOF
)
cat > "$CONF/nginx.conf" <<EOF
# SORMAS Connector: everything under this address goes to the connector service.
location ^~ $CONTEXT/sormas-rest/ {
    proxy_pass http://$LISTEN/;
    proxy_read_timeout 300s;
    client_max_body_size 20m;
}
EOF
cat > "$UNIT" <<EOF
[Unit]
Description=SORMAS Connector for DHIS2
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/bin/env python3 -B $APP/sormas_connector_service.py
EnvironmentFile=$CONF/service.env
User=sormas-connector
NoNewPrivileges=yes
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable sormas-connector >/dev/null 2>&1
systemctl restart sormas-connector
n=0
until [ "$(status "http://$LISTEN/info/version")" = 401 ]; do
    n=$((n + 1))
    [ $n -lt 15 ] || stop "the connector service did not start. See why with: sudo journalctl -u sormas-connector -n 30"
    sleep 1
done
say "The connector service is running."

# --- nginx -------------------------------------------------------------------
BACKUP=
if ! grep -qF "$LINE" "$SITE"; then
    BACKUP="/root/$(basename "$SITE").before-sormas-connector.$(date +%Y%m%d%H%M%S)"
    cp -p "$SITE" "$BACKUP"
    # Just above the first location for DHIS2, so it lands in the same server block.
    awk -v line="    $LINE" -v want="$CONTEXT" '
        !done && /^[[:space:]]*location[^{#]*/ && index($0, want) { print line; done = 1 }
        { print }' "$BACKUP" > "$SITE"
    if ! grep -qF "$LINE" "$SITE"; then
        stop "$SITE has no location for $CONTEXT. Add this line by hand inside the server block of DHIS2, then run: sudo nginx -t && sudo nginx -s reload
    $LINE"
    fi
fi
if ! nginx -t; then
    [ -z "$BACKUP" ] || cat "$BACKUP" > "$SITE"
    stop "nginx did not accept the new line, so it was taken out again. The message is above."
fi
nginx -s reload
sleep 1
[ -z "$BACKUP" ] || say "Backup of the nginx file: $BACKUP"

# Not logged in, so the connector's own refusal (401) is the right answer here.
CODE=$(status "$DHIS2_URL/sormas-rest/info/version" "$DHIS2_CONNECT")
say ""
if [ "$CODE" = 401 ]; then
    say "DONE. In DHIS2, open SORMAS Connector, leave the address empty and click Test connection."
else
    say "ALMOST: everything is installed, but $DHIS2_URL/sormas-rest/ answered $CODE instead of 401."
    say "The line '$LINE' is probably in the wrong server block of $SITE."
    exit 1
fi
