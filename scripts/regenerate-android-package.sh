#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

FORCE=0
OUTPUT=''
while (($#)); do
  case "$1" in
    --force) FORCE=1 ;;
    --output)
      shift
      [[ $# -gt 0 ]] || { echo '--output requires a directory' >&2; exit 2; }
      OUTPUT=$1
      ;;
    -h|--help)
      cat <<'HELP'
Usage: scripts/regenerate-android-package.sh [--force] [--output DIR]

Regenerates a complete Android source package from the current clean Git
checkpoint. It restores missing large snapshot assets, runs Expo prebuild on a
separate copy, compares provenance files, writes a manifest, and creates a ZIP.
It deliberately does not run Gradle/EAS/Dashboard APK signing or claim an APK.
HELP
      exit 0
      ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [[ -n "$(git diff --name-only)" || -n "$(git diff --cached --name-only)" || -n "$(git ls-files --others --exclude-standard)" ]]; then
  echo 'Refusing to package: Git working tree is not clean.' >&2
  git status --short >&2
  exit 1
fi

CHECKPOINT=$(git rev-parse HEAD)
SHORT=${CHECKPOINT:0:12}
if [[ -z "$OUTPUT" ]]; then OUTPUT="$ROOT/../studio-bangalimin-android-$SHORT"; fi
OUTPUT=$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$OUTPUT")
if [[ -e "$OUTPUT" ]]; then
  if ((FORCE)); then rm -rf "$OUTPUT"; else echo "Destination exists; use --force: $OUTPUT" >&2; exit 1; fi
fi
mkdir -p "$OUTPUT"
WORK="$OUTPUT/source"

if [[ ! -x node_modules/.bin/expo ]]; then
  echo 'Missing node_modules/.bin/expo; run pnpm install --frozen-lockfile first.' >&2
  exit 1
fi

# Keep secrets, generated caches, and the managed checkout out of the package.
tar \
  --exclude='./.git' --exclude='./node_modules' --exclude='./.expo' \
  --exclude='./dist' --exclude='./android' --exclude='./.env' --exclude='./.env.*' \
  --exclude='*.log' --exclude='./studio-bangalimin-android-*' \
  -cf - . | tar -xf - -C "$OUTPUT"
# The destination was empty, so the previous pipeline created no source folder;
# move the copied project into the named source directory.
mkdir -p "$WORK"
shopt -s dotglob nullglob
for item in "$OUTPUT"/*; do
  [[ "$item" == "$WORK" ]] && continue
  mv "$item" "$WORK/"
done
shopt -u dotglob nullglob

# Use the source checkout's installed toolchain only during prebuild; remove the
# link before archiving so the package contains no machine-specific path.
ln -s "$ROOT/node_modules" "$WORK/node_modules"
if [[ -f "$WORK/legacy/large-assets.json" ]]; then
  (cd "$WORK" && python3 scripts/restore-large-assets.py)
fi
(cd "$WORK" && CI=1 npx expo prebuild --platform android --no-install --skip-dependency-update react,react-native)
rm "$WORK/node_modules"

for file in pnpm-lock.yaml app.config.ts lib/studio-bridge.ts components/studio/studio-shell.tsx legacy/backend/server.mjs legacy/backend/song-download-proxy.mjs; do
  cmp -s "$ROOT/$file" "$WORK/$file" || { echo "Provenance mismatch: $file" >&2; exit 1; }
done
python3 - "$ROOT/package.json" "$WORK/package.json" <<'PY'
import json, sys
root = json.loads(open(sys.argv[1]).read())
staged = json.loads(open(sys.argv[2]).read())
# Expo prebuild changes these two starter scripts from expo start to expo run.
for package in (root, staged):
    package.get('scripts', {}).pop('android', None)
    package.get('scripts', {}).pop('ios', None)
if root != staged:
    raise SystemExit('Provenance mismatch: package.json (outside Expo android/ios script normalization)')
PY
[[ -d "$WORK/android" ]] || { echo 'Expo prebuild did not create source/android' >&2; exit 1; }

python3 - "$WORK" "$OUTPUT" "$CHECKPOINT" <<'PY'
import hashlib, json, os, sys
from pathlib import Path
work, output, checkpoint = map(Path, sys.argv[1:])
critical = [
    'package.json', 'pnpm-lock.yaml', 'app.config.ts',
    'lib/studio-bridge.ts', 'components/studio/studio-shell.tsx',
    'legacy/backend/server.mjs', 'legacy/backend/song-download-proxy.mjs',
    'android/app/src/main/AndroidManifest.xml',
]
files = {}
for rel in critical:
    path = work / rel
    if not path.is_file(): raise SystemExit(f'Missing critical file: {rel}')
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    files[rel] = {'bytes': path.stat().st_size, 'sha256': digest}
assets = []
manifest = work / 'legacy/large-assets.json'
if manifest.is_file():
    for entry in json.loads(manifest.read_text()):
        path = work / 'legacy/site' / entry['path']
        if not path.is_file(): raise SystemExit(f'Missing restored asset: {entry["path"]}')
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        if path.stat().st_size != entry['bytes'] or actual != entry['sha256']:
            raise SystemExit(f'Asset integrity failure: {entry["path"]}')
        assets.append({'path': entry['path'], 'bytes': path.stat().st_size, 'sha256': actual})
report = {
    'checkpoint': str(checkpoint),
    'package_identity': 'space.manus.bangalimin.t115241805590890',
    'source_root': str(work),
    'generated_android_directory': 'android/',
    'apk': {'built': False, 'signed': False, 'installed': False, 'note': 'Run Android APK (Personal Use) from the latest Dashboard checkpoint.'},
    'critical_files': files,
    'large_assets': assets,
}
(output / 'build-manifest.json').write_text(json.dumps(report, indent=2) + '\n')
PY

cat > "$OUTPUT/dashboard-apk-handoff.txt" <<EOF
Studio Bangalimin Android — Dashboard handoff
Checkpoint: $CHECKPOINT
Package: space.manus.bangalimin.t115241805590890

This package contains regenerated Expo Android source, not an APK.
In the Manus Dashboard, select Android APK (Personal Use) for the checkpoint
above, complete the Dashboard/Expo account form if requested, start the build,
download the resulting APK, record its SHA-256, install it on an emulator and
physical Android device, then run the device acceptance tests in README-ANDROID.md.
Do not put Expo tokens or provider keys in chat or in this package.
EOF

(cd "$OUTPUT" && zip -qr -9 "android-source-$SHORT.zip" source build-manifest.json dashboard-apk-handoff.txt)
sha256sum "$OUTPUT/android-source-$SHORT.zip" | tee "$OUTPUT/android-source-$SHORT.zip.sha256"
printf 'Generated Android source: %s\nZIP: %s\nManifest: %s\n' "$WORK" "$OUTPUT/android-source-$SHORT.zip" "$OUTPUT/build-manifest.json"
printf 'No APK was built, signed, installed, or device-tested by this script.\n'
