#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
image_id='^sha256:[a-f0-9]{64}$'
for name in JAVA_DOCKER_IMAGE CLASSROOM_GUI_JAVA_IMAGE CLASSROOM_GUI_DISPLAY_IMAGE; do
  [[ ${!name:-} =~ $image_id ]] || { echo "$name must be an immutable local sha256 image ID" >&2; exit 1; }
done
[[ ${JAVA_DOCKER_EXECUTABLE:-} == /* && -x ${JAVA_DOCKER_EXECUTABLE:-} ]] || { echo 'JAVA_DOCKER_EXECUTABLE must be an executable absolute path' >&2; exit 1; }
[[ ${JAVA_JOB_ROOT:-} == /* ]] || { echo 'JAVA_JOB_ROOT must be an absolute private Linux path' >&2; exit 1; }
[[ ! -L $JAVA_JOB_ROOT ]] || { echo 'JAVA_JOB_ROOT must not be a symlink' >&2; exit 1; }
bash "$root/classroom-chrome-extension/scripts/check-prerequisites.sh"
for name in JAVA_DOCKER_IMAGE CLASSROOM_GUI_JAVA_IMAGE CLASSROOM_GUI_DISPLAY_IMAGE; do
  actual=$("$JAVA_DOCKER_EXECUTABLE" image inspect --format '{{.Id}}' "${!name}")
  [[ $actual == "${!name}" ]] || { echo "$name is not available as the requested immutable image" >&2; exit 1; }
done
umask 077
mkdir -p -m 700 "$JAVA_JOB_ROOT"
resolved=$(realpath -e "$JAVA_JOB_ROOT")
[[ $resolved != "$root" && $resolved != "$root/"* && $(stat -c '%u:%a' "$JAVA_JOB_ROOT") == "$(id -u):700" ]] || {
  echo 'JAVA_JOB_ROOT must be private and outside the repository' >&2; exit 1;
}
cd "$root/server"
node dist/scripts/verify-java-isolation.js --standalone
python3 src/scripts/verify-java-gui-isolation.py --java-image "$CLASSROOM_GUI_JAVA_IMAGE" --display-image "$CLASSROOM_GUI_DISPLAY_IMAGE"
