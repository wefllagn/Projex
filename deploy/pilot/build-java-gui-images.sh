#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -s) == Linux ]] || { echo 'Linux Docker host required' >&2; exit 1; }
[[ ${1:-} =~ ^eclipse-temurin:17-jdk-jammy@sha256:[a-f0-9]{64}$ ]] || {
  echo 'Usage: build-java-gui-images.sh eclipse-temurin:17-jdk-jammy@sha256:<verified digest>' >&2; exit 1;
}
base=$1
docker image inspect "$base" >/dev/null || { echo 'Digest-pinned base is not available locally; pull and verify it first' >&2; exit 1; }
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
context=$(mktemp -d)
trap 'rm -f "$context/Dockerfile"; rmdir "$context"' EXIT
for kind in JavaGui JavaGuiDisplay; do
  cp "$here/$kind.Dockerfile" "$context/Dockerfile"
  tag="origin-${kind,,}:local"
  docker build --pull=false --build-arg "JAVA_BASE=$base" --tag "$tag" "$context"
  image=$(docker image inspect --format '{{.Id}}' "$tag")
  [[ $image =~ ^sha256:[a-f0-9]{64}$ ]] || { echo 'Docker did not return an immutable image ID' >&2; exit 1; }
  if [[ $kind == JavaGui ]]; then printf 'CLASSROOM_GUI_JAVA_IMAGE=%s\n' "$image";
  else printf 'CLASSROOM_GUI_DISPLAY_IMAGE=%s\n' "$image"; fi
done
