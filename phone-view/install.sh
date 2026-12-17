#!/bin/sh
# Install or update the Claude HQ phone view on a Debian server that already runs Tailscale (logged in).
# Run as root from a folder holding server.py, index.html, app.js and hq-phone.service.
# To update: copy the new files over and run it again; it touches only /opt/hq-phone and the hq-phone service.
# It makes a token once (/etc/hq-phone/token, root only) and never prints it.
set -eu
install -d -m 755 /opt/hq-phone
install -m 644 server.py index.html app.js /opt/hq-phone/
install -m 644 hq-phone.service /etc/systemd/system/hq-phone.service
install -d -m 700 /etc/hq-phone
if [ ! -s /etc/hq-phone/token ]; then
  umask 077
  python3 -c 'import secrets; print(secrets.token_urlsafe(32))' > /etc/hq-phone/token
  echo "made a new token in /etc/hq-phone/token"
fi
# the page answers on the Tailscale interface only; nothing is opened on the public interface
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q 'Status: active'; then
  ufw allow in on tailscale0 to any port 80 proto tcp comment 'hq-phone (tailnet only)' >/dev/null
fi
systemctl daemon-reload
systemctl enable hq-phone >/dev/null 2>&1
systemctl restart hq-phone
sleep 2
systemctl is-active hq-phone
