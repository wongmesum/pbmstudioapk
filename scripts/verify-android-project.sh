#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
OUTPUT="${1:-/home/ubuntu/bangalimin-native-source}"
if [ -e "$OUTPUT" ]; then
  printf 'Destination already exists: %s\n' "$OUTPUT" >&2
  exit 1
fi
mkdir -p "$OUTPUT"
# Keep the managed Expo working copy unchanged. This is a separate native source export.
tar --exclude='./.git' --exclude='./node_modules' --exclude='./legacy' --exclude='./verification' --exclude='./.expo' -cf - . | tar -xf - -C "$OUTPUT"
ln -s "$PWD/node_modules" "$OUTPUT/node_modules"
cd "$OUTPUT"
CI=1 npx expo prebuild --platform android --no-install --skip-dependency-update react,react-native
# No Gradle/EAS release build is run here. APK builds remain Dashboard user actions.
printf '\nGenerated Android project: %s/android\n' "$OUTPUT"
