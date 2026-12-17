# Origin Java Submission Tester — Chrome/Opera extension

**New Windows/WSL 2 setup:** [Fresh-machine setup, isolation verification and smoke tests](SETUP_WINDOWS_WSL.md). Follow that guide before loading the unpacked extension on another computer.

This is an **Origin Java Submission Tester Chrome/Opera browser extension integrated with the Google Classroom workflow**, not an official Google Classroom Add-on. It does not read Classroom pages or automatically retrieve submissions. The Instructor downloads Java work using Classroom's normal controls, then manually selects the local file or project folder in the extension's side panel. Local selection does **not** automatically verify that the file or folder came from the selected Classroom submission.

The preview remains local. **Compile & Run** sends selected Java source bytes and hashes, relative paths and an explicit Main class in project mode, and optional stdin to a separately started Origin Java tester. It does not create an Activity, academic submission, attempt, practice record, grade, feedback, Gradebook entry, or Git record. Local approval and a remembered execution credential control access to the tester; they **do not verify Google Instructor identity**. No Google OAuth, Classroom API, or Drive API is used.

## Load locally in Chrome or Opera

1. Open `chrome://extensions` in Chrome or `opera://extensions` in Opera.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose this `classroom-chrome-extension` directory.
4. Open `https://classroom.google.com` with a personal test account. In Classroom, download a synthetic `Main.java` through the normal Student-work interface, or use a known synthetic local Java file for the first preview check.
5. Click the **Origin Java Submission Tester** extension icon. Its side panel should open beside Classroom. Select **Java file** and choose a downloaded file, or select **Java project folder** and choose a downloaded project folder.
6. For a file, compare its filename, byte count, SHA-256, and read-only source. For a folder, inspect the project name, included Java files, total size, excluded-file notice, and manifest SHA-256. The provenance notice identifies a locally selected **file** or **project folder** and states that Classroom submission origin is not automatically verified.
7. Try opening the extension icon on a site other than Classroom. It should refuse to open the panel, show a `!` badge, and show a toolbar tooltip instructing you to open Classroom.

Do not use real Student work for the local prototype. **Java file** mode retains its one-file contract: `.java`, nonempty, at most 100 KiB, valid UTF-8, and one matching top-level standalone class. Package, module, multi-class, and Java Unicode-escape structures remain unsupported in that mode. **Java project folder** mode includes only `.java` files and shows the folder, relative file list, count, total size, and excluded non-Java count. Enter the intended **Main class** explicitly, such as `Main` or `com.student.project.Main`; the extension does not choose one. The source is never silently rewritten. Project resources, JARs, Maven, and Gradle remain unsupported. In project mode, **Console** is the default run mode; **GUI** launches Swing/AWT in the separately verified isolated GUI containers and opens the trusted loopback viewer. GUI mode hides console stdin. JavaFX and a host desktop display remain unsupported.

## Local tester setup

The dedicated tester is part of `server/`, but it is **not** mounted into Origin's normal academic API. Run it only on a Linux host whose Docker/AppArmor/cgroup isolation has passed Origin's full Console `verify-java-isolation` gate and GUI-specific isolation gate before GUI testing. Build the existing server package, then start `npm run start:classroom-tester` as a non-root user with permission to reach the Docker socket. The tester binds **only** `127.0.0.1` (default port `4317`). Do not start it in `local_process` mode.

Supply these process environment values privately; do not put a pairing code in a committed file or chat:

- `CLASSROOM_TESTER_EXTENSION_ORIGIN`: the exact `chrome-extension://<extension-id>` origin shown in the browser's extension manager.
- `CLASSROOM_TESTER_PAIRING_SECRET`: optional private approval capability of at least 32 characters. If absent, the tester generates one in memory at startup. The Instructor never enters it in the extension.
- `CLASSROOM_TESTER_STATE_DIR`: optional private Linux directory for the execution-credential verifier, default `~/.local/state/origin-classroom-tester`. Keep it outside the repository.
- `JAVA_DOCKER_EXECUTABLE`: absolute path to Docker, normally `/usr/bin/docker`.
- `JAVA_DOCKER_IMAGE`: the immutable local image ID from the approved Origin Java image build, never a tag.
- `JAVA_JOB_ROOT`: a private absolute Linux directory writable by the non-root tester account.
- `CLASSROOM_GUI_JAVA_IMAGE` and `CLASSROOM_GUI_DISPLAY_IMAGE`: immutable image IDs of the separately verified GUI Java and display images. Both are required to enable GUI mode; do not use mutable tags.
- `CLASSROOM_TESTER_PORT`: optional loopback port, default `4317`.

On startup, the tester verifies Docker's container host requirements and runs Origin's existing Java boundary probe before accepting requests. A failed check prevents listening. The single-file request retains its 100 KiB source limit. A project can include at most 32 Java files, 100 KiB per file and 512 KiB total decoded source, with at most eight path components and 240 UTF-8 bytes per relative path. Console execution accepts optional stdin up to 20,000 UTF-8 bytes; GUI mode uses the separate viewer for mouse and keyboard interaction and does not send console stdin. Student-source compilation is limited to ten seconds, Console runtime to three seconds, combined output to 65,536 bytes, and tester execution to one active request. GUI sessions are separately bounded to one active session, 120 seconds maximum and a 60-second idle target. The server checks the exact extension origin, localhost Host header, and issued execution credential, then verifies source and manifest hashes against the received bytes. The GUI viewer receives only a separate short-lived one-use ticket. Student Java has no general network access or host desktop mount. The extension requests access to a chosen HTTPS host only when the Instructor initiates a run; the default loopback host is predeclared.

For first use, open the extension on Classroom and click **Connect to local tester**. The tester opens a separate local Origin approval page in the system browser. Confirm the extension ID shown there, then explicitly click **Approve connection**. Return to the side panel; it should show **Connected** without displaying a secret. The approval expires after two minutes and can be used once. Everyday use needs no pairing field. **Disconnect and revoke** removes the remembered connection and invalidates its server-side verifier. If the extension is unavailable, a local operator can stop the tester and run `npm run start:classroom-tester -- --reset-pairings` with the same private startup environment; this removes the verifier without running Java. The local approval page is launched by the tester, not returned as a credential by the pairing API. Local pairing does not authenticate Google identity.

The **Tester address** field is under **Tester settings** in the side panel. It defaults to `http://127.0.0.1:4317` and also accepts an HTTPS origin for a future approved hosted deployment. A shared hosted service would need separately reviewed Instructor authentication, HTTPS reverse proxy, and deployment controls before exposure; this local pairing prototype is not that approval.

For a local Opera check, reload the unpacked extension at `opera://extensions`, open a personal test Classroom, then open the Origin side panel. In **Java project folder**, select a synthetic multi-file project, enter its Main class, leave **Console** selected, and verify Compile & Run output. Select a trusted Swing/AWT project, choose **GUI**, and select **Compile & Launch GUI**. The viewer opens in a separate loopback tab. Interact with the window and use **Stop GUI session** in the extension; verify the viewer ends. A compile error or invalid Main must show a result without opening a viewer. The tester must have passed both full isolation verifiers before manual use.

The header's **Dark / Light** button changes only the side-panel appearance. The selected preference is remembered in extension-local storage under a key separate from the tester connection and GUI session. With no saved preference, the panel initially follows the browser or operating system color preference.

Run focused checks from this directory with `npm test`. Chrome 116 or newer is required for the programmatic side-panel opening used here.
