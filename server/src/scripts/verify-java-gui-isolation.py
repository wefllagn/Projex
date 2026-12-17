#!/usr/bin/env python3
"""Gate 1 only: trusted Swing fixture on a private TigerVNC display.

No API, viewer, or Student-source input. Run as an authorized local Docker operator.
The two image IDs are immutable; changing either requires a fresh review.
"""
import fcntl
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import uuid

JAVA_IMAGE = None
DISPLAY_IMAGE = None
HOST_UID = os.getuid() if hasattr(os, "getuid") else 0
FIXTURE = Path(__file__).resolve().parents[2] / "tests/java/fixtures/GuiGateProbe.java"
RESULTS = []


def check(name, condition, detail=""):
    RESULTS.append((name, bool(condition), detail))
    print(f"{'PASS' if condition else 'FAIL'} {name}" + (f": {detail}" if detail else ""), flush=True)
    if not condition:
        raise RuntimeError(name)


def docker(*args, timeout=30, ok=True):
    result = subprocess.run(["docker", *map(str, args)], capture_output=True, text=True, timeout=timeout)
    if ok and result.returncode:
        raise RuntimeError(f"docker {args[0]} failed: {result.stderr.strip()[:300]}")
    return result


def hardened(name, image, memory="256m"):
    return ["--name", name, "--hostname=origin-gui-gate1", "--label", "origin.managed=java-gui-gate1",
            "--network=none", "--ipc=none", "--cgroupns=private", "--read-only",
            "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--security-opt=apparmor=docker-default", "--pids-limit=64",
            f"--memory={memory}", f"--memory-swap={memory}", "--cpus=1",
            "--ulimit=nofile=128:128", "--ulimit=fsize=16777216:16777216",
            "--ulimit=core=0:0", "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777",
            f"--user={HOST_UID}:{HOST_UID}", "--env=HOME=/tmp", "--env=LANG=C.UTF-8",
            "--log-driver=none", image]


def inspect(name):
    return json.loads(docker("inspect", name).stdout)[0]


def host_preflight():
    check("Linux and AppArmor filesystem", sys.platform == "linux" and Path("/sys/kernel/security/apparmor/.load").exists())
    check("non-root Docker operator", HOST_UID > 0)
    info = json.loads(docker("info", "--format", "{{json .}}").stdout)
    options = info.get("SecurityOptions", [])
    check("Docker Linux, cgroup v2, AppArmor, seccomp", info.get("OSType") == "linux" and
          info.get("CgroupVersion") == "2" and any("apparmor" in s for s in options) and
          any("seccomp" in s for s in options))
    for image in (JAVA_IMAGE, DISPLAY_IMAGE):
        check("Immutable GUI image available", inspect_image(image) == image, image[:28])


def inspect_image(image):
    return docker("image", "inspect", image, "--format", "{{.Id}}").stdout.strip()


def inspect_boundary(name, display=False):
    data = inspect(name)
    host = data["HostConfig"]
    check("non-root execution", HOST_UID > 0 and data["Config"]["User"] == f"{HOST_UID}:{HOST_UID}")
    check("network isolation", host["NetworkMode"] == "none" and not data["NetworkSettings"].get("Ports"))
    check("read-only protected filesystem", host["ReadonlyRootfs"] is True)
    check("capabilities dropped", "ALL" in host["CapDrop"])
    check("no-new-privileges and docker-default", "no-new-privileges" in host["SecurityOpt"] and "apparmor=docker-default" in host["SecurityOpt"])
    check("cgroup CPU/memory/PID bounds", host["NanoCpus"] == 1_000_000_000 and host["Memory"] == 268_435_456 and host["PidsLimit"] == 64)
    check("bounded writable tmpfs", host["Tmpfs"].get("/tmp", "").find("size=32m") >= 0)
    check("no Docker socket or host desktop mount", all(
        not any(forbidden in m["Source"] for forbidden in ("docker.sock", "wslg", "/.X11-unix"))
        for m in data["Mounts"]))
    if not display:
        mounts = {m["Destination"]: m for m in data["Mounts"]}
        check("Student display-only socket mount", set(mounts) == {"/tmp/.X11-unix", "/work"} and
              mounts["/tmp/.X11-unix"]["RW"] is False and mounts["/work"]["RW"] is False)
        check("no VNC socket visible to Student", "/viewer" not in mounts)


def runtime_probe(name):
    script = """set -eu
test "$(id -u)" = __HOST_UID__
grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/self/status
grep -q '^CapEff:[[:space:]]*0000000000000000$' /proc/self/status
grep -q '^Seccomp:[[:space:]]*2$' /proc/self/status
grep -q 'docker-default (enforce)' /proc/self/attr/current
test "$(cat /sys/fs/cgroup/memory.max)" = 268435456
test "$(cat /sys/fs/cgroup/pids.max)" = 64
test "$(cut -d' ' -f1 /sys/fs/cgroup/cpu.max)" = 100000
test ! -e /var/run/docker.sock
test ! -e /mnt/wslg/.X11-unix/X0
test ! -e /tmp/.X11-unix/X0
test -S /tmp/.X11-unix/X99
test ! -e /viewer/gui.sock
test -z "$(env | grep -Ei 'DATABASE|TOKEN|SECRET|PASSWORD|AZURE|GOOGLE' || true)"
test "$(df -B1 --output=size /tmp | tail -1 | tr -d ' ')" -le 33554432
! touch /work/cannot-write 2>/dev/null
test "$(wc -l < /proc/net/route)" = 1
""".replace("__HOST_UID__", str(HOST_UID))
    result = docker("exec", name, "sh", "-c", script, ok=False)
    check("live AppArmor/seccomp/caps/cgroups/filesystem/network probe", result.returncode == 0,
          result.stderr.strip()[:150] if result.returncode else "")


def prepare_fixture_workspace(root):
    dirs = {part: root / part for part in ("x11", "viewer", "work")}
    for directory in dirs.values():
        directory.mkdir(mode=0o700)
    source = dirs["work"] / "GuiGateProbe.java"
    shutil.copyfile(FIXTURE, source)
    source.chmod(0o600)
    private = all(path.stat().st_uid == HOST_UID and stat.S_IMODE(path.stat().st_mode) == 0o700
                  for path in (root, *dirs.values()))
    check("private operator-owned GUI fixture directories", HOST_UID > 0 and private)
    check("private operator-owned trusted source", source.stat().st_uid == HOST_UID and
          stat.S_IMODE(source.stat().st_mode) == 0o600 and source.read_bytes() == FIXTURE.read_bytes())
    return dirs


def main():
    host_preflight()
    names = []
    lock = open("/tmp/origin-java-gui-gate1.lock", "a+")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    check("single active GUI session", True)
    try:
        with tempfile.TemporaryDirectory(prefix="origin-gui-gate1-") as root:
            root = Path(root)
            dirs = prepare_fixture_workspace(root)
            key = secrets.token_hex(16)
            xmount = f"type=bind,src={dirs['x11']},dst=/tmp/.X11-unix"
            vmount = f"type=bind,src={dirs['viewer']},dst=/viewer"
            wmount = f"type=bind,src={dirs['work']},dst=/work"
            # The trusted compiler writes only this synthetic fixture, before GUI runtime.
            compiler = "origin-gui-compile-" + uuid.uuid4().hex
            names.append(compiler)
            docker("run", "--rm", "--name", compiler, "--network=none", "--read-only",
                   "--cap-drop=ALL", "--security-opt=no-new-privileges",
                   "--security-opt=apparmor=docker-default", "--pids-limit=64",
                   "--memory=256m", "--memory-swap=256m", "--cpus=1",
                   "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=32m", f"--user={HOST_UID}:{HOST_UID}",
                   "--mount", wmount, JAVA_IMAGE, "javac", "-proc:none", "-d", "/work", "/work/GuiGateProbe.java", timeout=45)
            check("trusted Swing fixture compiled", (dirs["work"] / "GuiGateProbe.class").exists())
            auth = "origin-gui-auth-" + uuid.uuid4().hex
            names.append(auth)
            docker("run", "--rm", "--name", auth, "--hostname=origin-gui-gate1", "--network=none", f"--user={HOST_UID}:{HOST_UID}",
                   "--mount", xmount, DISPLAY_IMAGE, "xauth", "-f", "/tmp/.X11-unix/.Xauthority",
                   "add", ":99", ".", key)
            check("private X authorization generated", (dirs["x11"] / ".Xauthority").exists())
            auth_listing = docker("run", "--rm", "--network=none", f"--user={HOST_UID}:{HOST_UID}",
                                  "--mount", xmount, DISPLAY_IMAGE, "xauth", "-f",
                                  "/tmp/.X11-unix/.Xauthority", "list").stdout.split()
            print("DIAGNOSTIC Xauth record address=" + (auth_listing[0] if auth_listing else "missing"), flush=True)
            display = "origin-gui-display-" + uuid.uuid4().hex
            names.append(display)
            opts = hardened(display, DISPLAY_IMAGE)
            opts[-1:-1] = ["--mount", xmount, "--mount", vmount]
            docker("run", "-d", *opts, "timeout", "--signal=KILL", "120s", "Xvnc", ":99",
                   "-geometry", "1024x768", "-depth", "24", "-rfbport", "-1",
                   "-rfbunixpath", "/viewer/gui.sock", "-rfbunixmode", "0600",
                   "-SecurityTypes", "None", "-SendCutText=0", "-AcceptCutText=0",
                   "-noclipboard", "-nolisten", "tcp", "-auth", "/tmp/.X11-unix/.Xauthority")
            for _ in range(30):
                if (dirs["x11"] / "X99").is_socket() and (dirs["viewer"] / "gui.sock").is_socket():
                    break
                time.sleep(.2)
            check("private X11 and VNC Unix sockets ready", (dirs["x11"] / "X99").is_socket() and
                  (dirs["viewer"] / "gui.sock").is_socket())
            inspect_boundary(display, display=True)
            display_command = inspect(display)["Config"]["Cmd"]
            check("VNC TCP disabled and clipboard synchronization disabled",
                  all(flag in display_command for flag in ("-rfbport", "-1", "-noclipboard",
                                                    "-SendCutText=0", "-AcceptCutText=0")) and
                  display_command[display_command.index("-rfbport") + 1] == "-1")
            check("no Gate 1 file-transfer path", all(m["Destination"] != "/work" for m in inspect(display)["Mounts"]))
            with socket.socket(socket.AF_UNIX) as viewer:
                viewer.settimeout(3)
                viewer.connect(str(dirs["viewer"] / "gui.sock"))
                check("trusted viewer socket speaks RFB", viewer.recv(12).startswith(b"RFB "))
            student = "origin-gui-java-" + uuid.uuid4().hex
            names.append(student)
            runtime = hardened(student, JAVA_IMAGE)
            runtime[-1:-1] = ["--mount", xmount + ",readonly", "--mount", wmount + ",readonly",
                              "--env=DISPLAY=:99", "--env=XAUTHORITY=/tmp/.X11-unix/.Xauthority"]
            docker("create", *runtime, "timeout", "--signal=KILL", "120s", "java", "-Xmx64m",
                   "-XX:ActiveProcessorCount=1", "-cp", "/work", "GuiGateProbe", "--hold")
            check("120-second hard command cap configured", "120s" in inspect(student)["Config"]["Cmd"])
            check("X authorization matches isolated Student hostname",
                  bool(auth_listing) and auth_listing[0].startswith(inspect(student)["Config"]["Hostname"] + "/unix:99"))
            running = {}
            def start():
                running["result"] = docker("start", "--attach", student, timeout=125, ok=False)
            thread = threading.Thread(target=start)
            thread.start()
            for _ in range(50):
                if inspect(student)["State"]["Running"]:
                    break
                time.sleep(.1)
            if not inspect(student)["State"]["Running"]:
                thread.join(3)
                state = inspect(student)["State"]
                display_state = inspect(display)["State"]
                output = running.get("result")
                print("DIAGNOSTIC Student state=" + json.dumps({
                    "ExitCode": state.get("ExitCode"), "OOMKilled": state.get("OOMKilled"),
                    "Error": state.get("Error"), "Running": state.get("Running")}), flush=True)
                print("DIAGNOSTIC display running=" + str(display_state.get("Running")), flush=True)
                print("DIAGNOSTIC Student hostname=" + inspect(student)["Config"]["Hostname"], flush=True)
                print("DIAGNOSTIC display hostname=" + inspect(display)["Config"]["Hostname"], flush=True)
                print("DIAGNOSTIC X socket present=" + str((dirs["x11"] / "X99").is_socket()), flush=True)
                if output:
                    print("DIAGNOSTIC Student stdout=" + output.stdout[:1200], flush=True)
                    print("DIAGNOSTIC Student stderr=" + output.stderr[:1200], flush=True)
            check("Student Java container running separately", inspect(student)["State"]["Running"])
            inspect_boundary(student)
            try:
                runtime_probe(student)
            except RuntimeError:
                thread.join(3)
                state = inspect(student)["State"]
                display_state = inspect(display)["State"]
                output = running.get("result")
                print("DIAGNOSTIC Student state=" + json.dumps({
                    "ExitCode": state.get("ExitCode"), "OOMKilled": state.get("OOMKilled"),
                    "Error": state.get("Error"), "Running": state.get("Running")}), flush=True)
                print("DIAGNOSTIC display running=" + str(display_state.get("Running")), flush=True)
                print("DIAGNOSTIC X socket present=" + str((dirs["x11"] / "X99").is_socket()), flush=True)
                if output:
                    print("DIAGNOSTIC Student stdout=" + output.stdout[:1200], flush=True)
                    print("DIAGNOSTIC Student stderr=" + output.stderr[:1200], flush=True)
                raise
            thread.join(35)
            if "result" not in running:
                current = inspect(student)["State"]
                print("DIAGNOSTIC fixture still running=" + str(current.get("Running")) +
                      " exit=" + str(current.get("ExitCode")), flush=True)
                process_list = docker("exec", student, "sh", "-c", "ps -eo pid,comm,args | head -12", ok=False)
                print("DIAGNOSTIC fixture processes=" + process_list.stdout[:700], flush=True)
                phase = docker("exec", student, "sh", "-c", "cat /tmp/gui-gate-phase 2>/dev/null", ok=False)
                print("DIAGNOSTIC fixture phase=" + phase.stdout.strip(), flush=True)
                threads = docker("exec", student, "jcmd", "7", "Thread.print", timeout=8, ok=False)
                main_thread = threads.stdout.split('"main"', 1)[-1][:1800]
                print("DIAGNOSTIC Java main thread=" + main_thread, flush=True)
            check("synthetic Swing window, text, input, button, screenshot state change",
                  "result" in running and running["result"].returncode == 0 and
                  "GUI_GATE_FIXTURE_PASS" in running["result"].stdout,
                  running.get("result", subprocess.CompletedProcess([], -1, "", "not completed")).stderr[:150])
            check("GUI process ended", not inspect(student)["State"]["Running"])
            # Short synthetic timeout proves the exact wrapper used with the 120-second cap.
            hang = "origin-gui-timeout-" + uuid.uuid4().hex
            names.append(hang)
            timed = hardened(hang, JAVA_IMAGE)
            timed[-1:-1] = ["--mount", wmount + ",readonly"]
            docker("create", *timed, "timeout", "--signal=KILL", "2s", "java", "-cp", "/work", "GuiGateProbe", "--hang")
            start_time = time.monotonic()
            docker("start", "--attach", hang, timeout=8, ok=False)
            state = inspect(hang)["State"]
            check("forced session timeout", not state["Running"] and state["ExitCode"] in (124, 137) and time.monotonic()-start_time < 7)
            abrupt = "origin-gui-abrupt-" + uuid.uuid4().hex
            names.append(abrupt)
            stop_opts = hardened(abrupt, JAVA_IMAGE)
            stop_opts[-1:-1] = ["--mount", wmount + ",readonly"]
            docker("create", *stop_opts, "java", "-cp", "/work", "GuiGateProbe", "--hang")
            docker("start", abrupt)
            docker("kill", abrupt)
            check("abrupt termination stops Student process", not inspect(abrupt)["State"]["Running"])
            for name in reversed(names):
                docker("rm", "--force", name)
            names.clear()
        check("session directory and sockets removed", not root.exists())
    finally:
        for name in reversed(names):
            docker("rm", "--force", name, ok=False)
        lock.close()
        Path("/tmp/origin-java-gui-gate1.lock").unlink(missing_ok=True)
    residual = docker("ps", "-a", "--filter", "label=origin.managed=java-gui-gate1", "--format", "{{.Names}}").stdout.strip()
    check("all Gate 1 containers and lock removed", not residual and
          not Path("/tmp/origin-java-gui-gate1.lock").exists())
    print("GUI GATE 1 PASS", flush=True)


if __name__ == "__main__":
    try:
        parser = argparse.ArgumentParser(description="Verify isolated Swing execution with immutable local GUI image IDs")
        parser.add_argument("--java-image", required=True)
        parser.add_argument("--display-image", required=True)
        args = parser.parse_args()
        import re
        image_id = re.compile(r"sha256:[a-f0-9]{64}\Z")
        if not image_id.fullmatch(args.java_image) or not image_id.fullmatch(args.display_image):
            parser.error("both image IDs must be immutable sha256:<64 lowercase hex> values")
        JAVA_IMAGE = args.java_image
        DISPLAY_IMAGE = args.display_image
        main()
    except Exception as error:
        print(f"GUI GATE 1 FAIL: {error}", file=sys.stderr)
        sys.exit(1)
