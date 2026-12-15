#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ "$#" -eq 0 ]; then
  echo "apply-client-data.sh is a command-line tool: open a terminal in this folder and run it with a command."
  echo
  echo "Usage: bash apply-client-data.sh <command> [options]"
  echo "  plan      build and check the client data, change nothing in the client"
  echo "  apply     apply the client data to the EVE client"
  echo "  status    show what is applied"
  echo "  rollback  restore the client files from the backup"
  echo "  profile   create a profile for a new client build (Windows only)"
  echo
  echo "Example:"
  echo "  bash apply-client-data.sh apply --client \"\$HOME/path/to/EVE/tq\""
  echo
  echo "Close the EVE client and the launcher first."
  echo "Needs Python 3.11 or newer (python3)."
  exit 1
fi

python=""
for candidate in "${CUSTOMTYPES_PYTHON:-}" python3.14 python3.13 python3.12 python3.11 python3; do
  [ -n "$candidate" ] || continue
  command -v "$candidate" >/dev/null 2>&1 || continue
  if "$candidate" -I -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' >/dev/null 2>&1; then
    python="$candidate"
    break
  fi
done

if [ -z "$python" ]; then
  echo "Python 3.11 or newer (python3) was not found. Install it with the system package manager" >&2
  echo "(Fedora/Bazzite usually have it as /usr/bin/python3; Debian/Ubuntu: sudo apt install python3)," >&2
  echo "or set CUSTOMTYPES_PYTHON to its path." >&2
  exit 1
fi

exec "$python" -B "$here/apply_client_data.py" "$@"
