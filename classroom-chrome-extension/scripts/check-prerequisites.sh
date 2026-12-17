#!/usr/bin/env bash
# Read-only checks. Never repairs host security or Docker configuration.
set -u
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
failed=0
pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s — ACTION REQUIRED\n' "$1"; failed=1; }

[[ $(uname -s) == Linux ]] && pass 'Linux host' || fail 'Linux host (use WSL 2 Ubuntu on Windows)'
if [[ -n ${WSL_DISTRO_NAME:-} ]] || grep -qi microsoft /proc/version 2>/dev/null; then
  pass 'WSL detected; confirm version 2 with wsl --list --verbose in Windows'
else
  pass 'Native Linux host; WSL is unnecessary'
fi
if [[ -r /etc/os-release ]]; then
  . /etc/os-release
  if [[ ${ID:-} == ubuntu && ${VERSION_ID:-} == 24.04 ]]; then
    pass 'recommended Ubuntu 24.04 LTS'
  elif [[ ${ID:-} == ubuntu ]]; then
    printf 'ACTION REQUIRED Ubuntu %s: 24.04 LTS is the documented baseline; verify this host independently\n' "${VERSION_ID:-unknown}"
  else
    fail 'Ubuntu distribution'
  fi
else
  fail 'readable Linux distribution identification'
fi
if command -v node >/dev/null && command -v npm >/dev/null; then
  version=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)
  [[ $version == 24 ]] && pass 'Node 24 and npm' || fail 'Node 24 and npm'
else fail 'Node 24 and npm'; fi
command -v python3 >/dev/null && pass 'Python 3 for GUI verifier' || fail 'Python 3 for GUI verifier'
command -v docker >/dev/null && pass 'Docker CLI' || fail 'Docker CLI'
if command -v docker >/dev/null; then
  if info=$(docker info --format '{{.OSType}}|{{.CgroupVersion}}|{{json .SecurityOptions}}' 2>/dev/null); then
    pass 'current user can reach Docker daemon'
  else
    fail 'Docker daemon access for current user'
    info=''
  fi
  [[ $info == linux\|2\|* ]] && pass 'Docker Linux and cgroup v2' || fail 'Docker Linux and cgroup v2'
  [[ $info == *apparmor* ]] && pass 'Docker AppArmor capability' || fail 'Docker AppArmor capability'
  [[ $info == *seccomp* ]] && pass 'Docker seccomp capability' || fail 'Docker seccomp capability'
fi
[[ $(findmnt -n -o FSTYPE /sys/kernel/security 2>/dev/null) == securityfs ]] && pass 'securityfs mounted' || fail 'securityfs mounted at /sys/kernel/security'
[[ -e /sys/kernel/security/apparmor/.load ]] && pass 'AppArmor filesystem' || fail 'AppArmor filesystem'
if command -v aa-status >/dev/null && aa-status --enabled >/dev/null 2>&1; then
  pass 'AppArmor module enabled'
else fail 'AppArmor module enabled'; fi
if status=$(aa-status 2>/dev/null) && [[ $status == *'profiles are in enforce mode'* && $status == *docker-default* ]]; then
  pass 'AppArmor enforced profiles and docker-default'
elif command -v sudo >/dev/null && status=$(sudo -n aa-status 2>/dev/null) &&
     [[ $status == *'profiles are in enforce mode'* && $status == *docker-default* ]]; then
  pass 'AppArmor enforced profiles and docker-default (privileged read-only status)'
else
  fail 'AppArmor enforced profiles and docker-default (operator may authorize sudo -v before retry)'
fi
for file in server/package-lock.json server/src/scripts/verify-java-gui-isolation.py deploy/pilot/Java.Dockerfile deploy/pilot/JavaGui.Dockerfile deploy/pilot/JavaGuiDisplay.Dockerfile classroom-chrome-extension/manifest.json; do
  [[ -f $root/$file ]] && pass "repository file $file" || fail "repository file $file"
done
if command -v node >/dev/null; then
  node -e 'const s=require("net").createServer();s.once("error",()=>process.exit(1));s.listen(0,"127.0.0.1",()=>s.close())' >/dev/null 2>&1 && pass 'IPv4 loopback bind' || fail 'IPv4 loopback bind'
fi
exit "$failed"
