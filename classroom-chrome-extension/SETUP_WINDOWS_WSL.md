# Fresh Windows + WSL 2 setup: Origin Java Submission Tester

This is a local Chrome/Opera extension used beside Google Classroom, **not** an official Classroom Add-on. The Instructor downloads work through Classroom and selects it locally; Origin cannot verify that a selected file came from a particular Classroom submission. Local pairing authorizes tester access, **not** Google Instructor identity. Use synthetic work for setup. Do not use this loopback prototype as a public service.

## 1. Operator-controlled prerequisites (first time only)

Recommended host: Windows 10/11 with WSL 2 and **Ubuntu 24.04 LTS**. The full local isolation gate must pass on the actual host. Windows feature enablement, installation, account creation, administrator approval, and reboots are deliberate user/operator actions; repository scripts do none of these. From Windows PowerShell, inspect `wsl --status`, `wsl --list --online`, and `wsl --list --verbose`. If the official list offers `Ubuntu-24.04`, an authorized user can install it with `wsl --install -d Ubuntu-24.04`; otherwise use the exact listed Ubuntu 24.04 distribution name. Follow [Microsoft's WSL instructions](https://learn.microsoft.com/windows/wsl/install/) and create your own Linux user at the prompt. Require the distro to report Version 2. Use Ubuntu's normal systemd startup. A native Linux host with the same verified security properties can also run the tester.

Inside Ubuntu, install Docker Engine using the [official Ubuntu instructions](https://docs.docker.com/engine/install/ubuntu/) (not the convenience script). Install Linux Node.js **24** and npm from the [official Node distribution](https://nodejs.org/en/download), with its vendor checksum verification. Install Python 3 and the Ubuntu `apparmor` utilities if absent. Check `node --version`, `npm --version`, `python3 --version`, `docker version`, and `docker info`. Decide explicitly whether the Linux user may access Docker; membership in the Docker group grants root-level host control. If an authorized operator chooses that option, Docker's [post-install procedure](https://docs.docker.com/engine/install/linux-postinstall/) uses `sudo usermod -aG docker "$USER"`, followed by signing out and back in and verifying `docker info` **without sudo**. The repository scripts never run this command. Do not loosen Docker socket permissions or expose a Docker TCP listener.

AppArmor, `securityfs`, default seccomp and cgroup v2 are mandatory. On WSL, first check `findmnt /sys/kernel/security`, `/sys/kernel/security/apparmor/.load`, `sudo aa-status`, and `docker info`. If the kernel does not report AppArmor, an operator must review and preserve any existing `%USERPROFILE%\.wslconfig`, then add `kernelCommandLine=security=apparmor` under `[wsl2]` without overwriting other settings. A WSL shutdown/relaunch is needed for that kernel option. Do not apply this blindly to an existing custom kernel configuration.

If the kernel supports AppArmor but `securityfs` is unmounted, inspect `systemctl cat origin-wsl-securityfs.service` and the current AppArmor/Docker ordering before adding anything. The development laptop's verified **operator-controlled** persistent pattern was a systemd one-shot unit at `/etc/systemd/system/origin-wsl-securityfs.service`. Microsoft documents `kernelCommandLine` and other `.wslconfig` settings in its [WSL configuration guide](https://learn.microsoft.com/windows/wsl/wsl-config/).

```ini
[Unit]
Description=Mount securityfs before AppArmor on WSL
DefaultDependencies=no
After=local-fs.target
Before=apparmor.service docker.service sysinit.target
ConditionPathExists=/sys/kernel/security

[Service]
Type=oneshot
ExecStart=/usr/bin/mount -t securityfs securityfs /sys/kernel/security
RemainAfterExit=yes

[Install]
WantedBy=sysinit.target
```

Only an authorized operator should create/enable this unit, and only if no suitable mount/unit already exists. It is **not** installed by repository scripts. After reviewing the unit, the operator uses `sudo systemctl daemon-reload` and `sudo systemctl enable origin-wsl-securityfs.service`, then deliberately runs `wsl --shutdown` from Windows PowerShell and relaunches Ubuntu. This pattern was observed on Ubuntu 26.04.1; **Ubuntu 24.04 must pass the same actual verification**, rather than being assumed compatible. Require `findmnt -n -o FSTYPE /sys/kernel/security` to report `securityfs`, `.load` to exist, `systemctl is-active origin-wsl-securityfs apparmor docker` to report `active`, `sudo aa-status` to show enforced `docker-default`, and `docker info` to show Linux, cgroup v2, AppArmor and seccomp after the relaunch. Stop if the gate fails. Never use `local_process` or disable a required isolation check as a workaround.

## 2. Clone, dependencies and read-only prerequisite check

Clone the approved branch to a normal Ubuntu working directory (for example, under your Linux home). Do not place private tester state inside the clone. From Ubuntu:

```bash
git clone --branch iteration-2/freiser-google-classroom-plugin https://github.com/wefllagn/Projex.git origin-classroom-tester
cd origin-classroom-tester
cd server
npm ci
npm run prisma:generate
npm run build
cd ..
bash classroom-chrome-extension/scripts/check-prerequisites.sh
```

`npm ci` uses the committed lockfile; `prisma:generate` generates types for the shared server build but does **not** migrate or connect to a database. The standalone tester itself does not need PostgreSQL, `DATABASE_URL`, the normal academic API, an Origin account, or an academic worker. The checker prints `PASS`, `FAIL`, or `ACTION REQUIRED` and does not repair the host. On Windows, verify that the tester's `127.0.0.1:4317` is reachable from the browser after startup; WSL loopback forwarding may vary by host configuration. Do not expose the port to a LAN.

Some Ubuntu installations restrict reading the AppArmor profile list. In that case, an authorized operator may use `sudo -v` to authorize the check temporarily, then rerun the checker. The checker **fails closed** if it still cannot prove enforced profiles and `docker-default`. Docker access must work for the **same non-root user** that will run the tester; do not run the tester as root to bypass a group/permission problem.

## 3. Build all three Java images

From the repository root on Ubuntu, inspect the current official Temurin Java 17 Jammy base digest and verify vendor/architecture. Replace `VERIFIED_BASE_DIGEST` with the actual 64-character digest; never use a mutable tag as an execution identity.

```bash
docker pull eclipse-temurin:17-jdk-jammy
docker image inspect --format '{{json .RepoDigests}}' eclipse-temurin:17-jdk-jammy
export ORIGIN_TEMURIN_BASE='eclipse-temurin:17-jdk-jammy@sha256:VERIFIED_BASE_DIGEST'
bash deploy/pilot/build-java-image.sh "$ORIGIN_TEMURIN_BASE"
bash deploy/pilot/build-java-gui-images.sh "$ORIGIN_TEMURIN_BASE"
```

Record the three printed **local image IDs** privately: Console `JAVA_DOCKER_IMAGE`, GUI Java `CLASSROOM_GUI_JAVA_IMAGE`, and GUI display `CLASSROOM_GUI_DISPLAY_IMAGE`. Each must be `sha256:` followed by 64 lowercase hex characters. Image IDs change when built again. The GUI build script uses only its Dockerfile as context; it does not send the checkout, secrets, or Student files to Docker.

## 4. Verify isolation before running Java

In the same Ubuntu shell, set these non-secret, process-local values using your newly printed image IDs and a private Linux job directory. Set the browser extension origin after loading the extension in Step 5.

```bash
export JAVA_DOCKER_EXECUTABLE=/usr/bin/docker
export JAVA_DOCKER_IMAGE='sha256:CONSOLE_IMAGE_ID'
export CLASSROOM_GUI_JAVA_IMAGE='sha256:GUI_JAVA_IMAGE_ID'
export CLASSROOM_GUI_DISPLAY_IMAGE='sha256:GUI_DISPLAY_IMAGE_ID'
export JAVA_JOB_ROOT="$HOME/.local/state/origin-classroom-tester/jobs"
export CLASSROOM_TESTER_STATE_DIR="$HOME/.local/state/origin-classroom-tester/pairing"
bash classroom-chrome-extension/scripts/verify-isolation.sh
```

Replace each placeholder with its full image ID; keep the `sha256:` prefix only once. The verifier wrapper validates all three local IDs, runs the **full existing Console verifier** in its standalone configuration, then the **full GUI verifier** using the two supplied IDs. Require every check and final gate to report PASS. The standalone Console configuration supplies only Java container settings; normal server environment validation remains unchanged. No database or academic service is needed. If any check fails, stop and fix the host cause before starting the tester.

## 5. Load the extension and record its ID

- Chrome: open `chrome://extensions` (Chrome 116 or newer).
- Opera: open `opera://extensions` (Chromium Side Panel support is required; the accepted prototype was manually tested in Opera).

Turn on **Developer mode**, choose **Load unpacked**, and select this clone's `classroom-chrome-extension` directory. Copy the 32-letter extension ID shown in the extension manager. The exact ID changes with the unpacked installation. In the Ubuntu shell, set:

```bash
export CLASSROOM_TESTER_EXTENSION_ORIGIN='chrome-extension://PASTE_THE_32_LETTER_ID'
export CLASSROOM_TESTER_PORT=4317
```

The origin is the extension's internal origin even when the browser is Opera. Never use `*` or a webpage origin. If you reload/reinstall the extension and its ID changes, update this value and restart the tester.

## 6. Start, pair and use

From the repository root in Ubuntu, as a **non-root** user with approved Docker access:

```bash
bash classroom-chrome-extension/scripts/start-local-tester.sh
```

The helper checks prerequisites, values, image IDs, private paths and compiled server artifacts. The tester itself runs a container boundary probe before binding **only `127.0.0.1:4317`**. Keep this terminal running while using the extension. No pairing secret should be put in Git, a screenshot, or chat; the tester generates its private approval capability if none is provided. The hashed credential verifier is stored under the owner-readable state directory outside the repository.

Open `https://classroom.google.com`, click the Origin toolbar icon, and choose **Connect to local tester**. The tester opens a trusted local Origin approval page in the system browser. Verify the displayed extension ID and explicitly select **Approve connection**. Return to the side panel and require **Connected**. The one-use approval expires after two minutes. Normal subsequent use reuses the extension-local credential; no pairing field or terminal secret retrieval is needed. **Disconnect and revoke** invalidates the connection. If the extension is unavailable, stop the tester and use `npm run start:classroom-tester -- --reset-pairings` from `server` with the same private process environment, then restart and re-pair.

## 7. Synthetic smoke tests

Use the checked-in harmless fixtures described in [fixtures/README.md](fixtures/README.md):

1. **Console file:** choose **Java file**, select `fixtures/single-file/Main.java`, choose **Console**, and expect `Origin single-file smoke: 13`.
2. **Console folder:** choose **Java project folder**, select `fixtures/console-project`, enter Main class `Main`, choose **Console**, and expect `Origin project smoke: 13`.
3. **Swing GUI folder:** choose `fixtures/swing-project`, enter Main class `Main`, choose **GUI**, and click **Compile & Launch GUI**. In the separate loopback viewer, type `hello`, click **Apply**, and expect `Accepted: hello`; then stop the session and confirm the viewer ends.

The side panel must continue to show the local-selection provenance warning. JavaFX, Maven, Gradle, JARs, external Student dependencies, and project resources are unsupported. Student Java stays in the verified isolated containers without general network access or the host desktop mount.

The setup tooling and isolation workflow were verified on the development laptop's Ubuntu 26.04 WSL environment. A completely separate fresh Windows machine has **not** been acceptance-tested. Ubuntu 24.04 LTS remains the recommended documented baseline and must pass its own security gates.

## Everyday startup

After the first-time host setup, image build, verification and pairing: start Ubuntu/Docker, confirm `bash classroom-chrome-extension/scripts/check-prerequisites.sh` passes, export the same image IDs, paths and exact extension origin in the current private shell, then run `bash classroom-chrome-extension/scripts/start-local-tester.sh`. Open Classroom and the Origin side panel; it should recognize the saved connection. Repeat full isolation verification after host/security changes or an image rebuild. Do not put credentials in shell history or repository files.

## Troubleshooting

- **Disconnected:** confirm the tester is running and the side panel Tester address is `http://127.0.0.1:4317`. Re-pair only if the local credential was revoked or reset.
- **Docker unavailable:** check `docker info` as the same non-root Linux user. Review daemon status and deliberate Docker authorization; never loosen socket permissions.
- **AppArmor/securityfs failure:** check `findmnt /sys/kernel/security`, `/sys/kernel/security/apparmor/.load`, `aa-status`, and Docker security options. Stop before Java execution until every gate passes.
- **Wrong extension ID:** compare the extension manager ID with `CLASSROOM_TESTER_EXTENSION_ORIGIN`; restart the tester after correcting it.
- **Stale image ID:** inspect the three local images and update the process-local IDs. Re-run both isolation verifiers before starting the tester.
- **Viewer fails:** require the GUI verifier to pass, confirm both GUI image IDs are set, and check that the viewer remains on loopback. Stop the session on failure.
- **WSL loopback issue:** test `http://127.0.0.1:4317` from Windows after the tester reports ready; inspect WSL networking/forwarding without opening a LAN listener.
- **Port 4317 occupied:** stop the known conflicting process or select another unused loopback port with `CLASSROOM_TESTER_PORT`, then update the extension Tester address. Do not kill unknown processes.
