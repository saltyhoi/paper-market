#!/bin/zsh
cd -- "${0:A:h}" || exit 1
if /usr/bin/curl --silent --fail --max-time 1 http://127.0.0.1:8765/app.js >/dev/null; then
  open http://127.0.0.1:8765/
  exit
fi
(sleep 1; open http://127.0.0.1:8765/) &
exec python3 server.py
