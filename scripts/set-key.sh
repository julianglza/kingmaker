#!/bin/sh
# Usage: ./scripts/set-key.sh NAME
# Prompts for a secret without showing it and writes NAME=<value> into .env.
set -e
name="$1"
case "$name" in
  ''|*[!A-Z0-9_]*) echo "Usage: ./scripts/set-key.sh NAME   (e.g. X_BEARER_TOKEN)"; exit 1 ;;
esac
cd "$(dirname "$0")/.."
printf 'Paste %s and press Enter (input is hidden): ' "$name"
stty -echo 2>/dev/null || true; trap 'stty echo 2>/dev/null || true' EXIT
IFS= read -r value
stty echo 2>/dev/null || true; trap - EXIT; echo
[ -n "$value" ] || { echo "Nothing entered; .env unchanged."; exit 1; }
SECRET_NAME="$name" SECRET_VALUE="$value" python3 - <<'PY'
import os, re
name, value = os.environ["SECRET_NAME"], os.environ["SECRET_VALUE"].strip()
path = ".env"
text = open(path).read() if os.path.exists(path) else ""
line = f"{name}={value}"
if re.search(rf"^{name}=.*$", text, re.M):
    text = re.sub(rf"^{name}=.*$", lambda _: line, text, flags=re.M)
else:
    text += ("" if text.endswith("\n") or not text else "\n") + line + "\n"
open(path, "w").write(text)
os.chmod(path, 0o600)
print(f"{name} saved to .env ({len(value)} characters).")
PY
