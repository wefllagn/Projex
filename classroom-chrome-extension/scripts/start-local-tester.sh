#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
[[ $(id -u) -ne 0 ]] || { echo 'Run the tester as a non-root Docker-authorized user' >&2; exit 1; }
[[ ${CLASSROOM_TESTER_EXTENSION_ORIGIN:-} =~ ^chrome-extension://[a-p]{32}$ ]] || { echo 'Set the exact CLASSROOM_TESTER_EXTENSION_ORIGIN shown by the browser' >&2; exit 1; }
[[ ${JAVA_DOCKER_IMAGE:-} =~ ^sha256:[a-f0-9]{64}$ ]] || { echo 'Set an immutable JAVA_DOCKER_IMAGE' >&2; exit 1; }
for name in CLASSROOM_GUI_JAVA_IMAGE CLASSROOM_GUI_DISPLAY_IMAGE; do
  [[ ${!name:-} =~ ^sha256:[a-f0-9]{64}$ ]] || { echo "Set an immutable $name" >&2; exit 1; }
done
[[ ${JAVA_DOCKER_EXECUTABLE:-} == /* && -x ${JAVA_DOCKER_EXECUTABLE:-} ]] || { echo 'Set absolute executable JAVA_DOCKER_EXECUTABLE' >&2; exit 1; }
[[ ${JAVA_JOB_ROOT:-} == /* && ${CLASSROOM_TESTER_STATE_DIR:-} == /* ]] || { echo 'Set absolute private JAVA_JOB_ROOT and CLASSROOM_TESTER_STATE_DIR' >&2; exit 1; }
for name in JAVA_JOB_ROOT CLASSROOM_TESTER_STATE_DIR; do
  [[ ${!name} != "$root" && ${!name} != "$root/"* ]] || { echo "$name must be outside the repository" >&2; exit 1; }
  [[ ! -L ${!name} ]] || { echo "$name must not be a symlink" >&2; exit 1; }
done
[[ ${CLASSROOM_TESTER_PORT:-4317} =~ ^[0-9]+$ ]] && (( ${CLASSROOM_TESTER_PORT:-4317} >= 1024 && ${CLASSROOM_TESTER_PORT:-4317} <= 65535 )) || { echo 'Invalid loopback tester port' >&2; exit 1; }
bash "$root/classroom-chrome-extension/scripts/check-prerequisites.sh"
for name in JAVA_DOCKER_IMAGE CLASSROOM_GUI_JAVA_IMAGE CLASSROOM_GUI_DISPLAY_IMAGE; do
  [[ $("$JAVA_DOCKER_EXECUTABLE" image inspect --format '{{.Id}}' "${!name}") == "${!name}" ]] || { echo "$name is unavailable" >&2; exit 1; }
done
[[ -f $root/server/dist/scripts/start-classroom-tester.js ]] || { echo 'Build server first: cd server && npm run build' >&2; exit 1; }
umask 077
mkdir -p -m 700 "$JAVA_JOB_ROOT" "$CLASSROOM_TESTER_STATE_DIR"
for name in JAVA_JOB_ROOT CLASSROOM_TESTER_STATE_DIR; do
  resolved=$(realpath -e "${!name}")
  [[ $resolved != "$root" && $resolved != "$root/"* ]] || { echo "$name resolves inside the repository" >&2; exit 1; }
  [[ $(stat -c '%u:%a' "${!name}") == "$(id -u):700" ]] || { echo "$name must be owned by this user with mode 700" >&2; exit 1; }
done
cd "$root/server"
exec npm run start:classroom-tester
