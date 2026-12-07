#!/usr/bin/env bash
set -euo pipefail

# Read-only production smoke test. Credentials must come from environment.
# Required: BPM_ADMIN_USER, BPM_ADMIN_PASS
# Optional: ADMIN_BASE_URL=https://studio.bangalimin.com/bangalimin

BASE_URL="${ADMIN_BASE_URL:-https://studio.bangalimin.com/bangalimin}"
BASE_URL="${BASE_URL%/}"
: "${BPM_ADMIN_USER:?Set BPM_ADMIN_USER in the environment}"
: "${BPM_ADMIN_PASS:?Set BPM_ADMIN_PASS in the environment}"
tmpdir=$(mktemp -d); trap 'rm -rf "$tmpdir"' EXIT
jar="$tmpdir/cookies.txt"

expect_status() { [[ "$1" == "$2" ]] || { echo "FAIL $3: HTTP $2 (expected $1)" >&2; exit 1; }; echo "PASS $3: HTTP $2"; }
check_result_bool() { python3 - "$1" "$2" "$3" <<'PY'
import json,sys
p,key,label=sys.argv[1:]
d=json.load(open(p)).get('result',{})
if d.get(key) is not True: raise SystemExit(f'FAIL {label}: expected result.{key}=true')
print(f'PASS {label}')
PY
}
check_list() { python3 - "$1" <<'PY'
import json,sys
d=json.load(open(sys.argv[1])).get('result',{})
if not isinstance(d.get('licenses'),list) or not isinstance(d.get('trials'),list): raise SystemExit('FAIL license list shape')
print(f"PASS license list shape: {len(d['licenses'])} licenses, {len(d['trials'])} trials")
PY
}

login_fn=89f029f4fc21ed092423cd54f44fb61078423691288a3a89663a6e0973cd86ea
session_fn=de6c17ff3f303443a6e757a43fad4d339c0557719bb7e7298fa4c78a43322642
list_fn=2cad875fd39f06c1f1d6fd523eea0f5da9208bac67ffcce263c8f3a88f17488a

code=$(curl --silent --show-error --output "$tmpdir/unauth.body" --write-out '%{http_code}' "$BASE_URL/api/admin/provider-keys")
expect_status 401 "$code" 'provider keys reject unauthenticated request'

payload=$(python3 -c 'import json,os; print(json.dumps({"username":os.environ["BPM_ADMIN_USER"],"password":os.environ["BPM_ADMIN_PASS"]}))')
code=$(curl --silent --show-error --output "$tmpdir/login.body" --write-out '%{http_code}' \
  --cookie-jar "$jar" -H 'Content-Type: application/json' --data "$payload" \
  "$BASE_URL/_serverFn/$login_fn")
expect_status 200 "$code" 'admin login'
check_result_bool "$tmpdir/login.body" ok 'admin login accepted'

code=$(curl --silent --show-error --output "$tmpdir/session.body" --write-out '%{http_code}' --cookie "$jar" "$BASE_URL/_serverFn/$session_fn")
expect_status 200 "$code" 'admin session check'
check_result_bool "$tmpdir/session.body" admin 'admin session is active'

code=$(curl --silent --show-error --output "$tmpdir/list.body" --write-out '%{http_code}' --cookie "$jar" "$BASE_URL/_serverFn/$list_fn")
expect_status 200 "$code" 'license list'
check_list "$tmpdir/list.body"

origin=$(python3 -c 'import urllib.parse,os; print(urllib.parse.urlparse(os.environ["ADMIN_BASE_URL"]).scheme+"://"+urllib.parse.urlparse(os.environ["ADMIN_BASE_URL"]).netloc)' 2>/dev/null || true)
origin="${origin:-https://studio.bangalimin.com}"
code=$(curl --silent --show-error --output "$tmpdir/provider.body" --write-out '%{http_code}' \
  --cookie "$jar" -H "Origin: $origin" "$BASE_URL/api/admin/provider-keys")
expect_status 200 "$code" 'provider key status'
python3 - "$tmpdir/provider.body" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
flags=d.get('configured')
if not isinstance(flags,dict) or any(not isinstance(v,bool) for v in flags.values()): raise SystemExit('FAIL provider status shape or key leak')
print('PASS provider key status shape: boolean flags only')
PY

echo 'Admin read-only smoke test completed.'
