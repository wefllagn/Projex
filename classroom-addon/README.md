# Classroom add-on feasibility prototype (historical)

This directory preserves the earlier **Google Classroom content-type add-on feasibility prototype**. It is **not** the approved Origin Java Submission Tester deliverable and has not been verified inside a live Classroom add-on iframe. The approved local prototype is the [Chrome/Opera extension](../classroom-chrome-extension/README.md), which manually selects downloaded Java work and uses a separately started isolated local tester. Do not deploy or describe this add-on prototype as the working Compile & Run integration.

This prototype's Teacher View only previews one downloaded local `.java` file: filename, byte size, SHA-256, and read-only source. It does **not** upload, save, compile, or run the file. The selected file is **not automatically verified** as a Classroom submission. The Google setup steps below document the uncompleted add-on feasibility path, not requirements for using the approved extension.

## Google prerequisites

1. Obtain a Google Workspace for Education test domain and a Teacher with a Teaching & Learning or Education Plus license. A personal Google account may create a Classroom course but may be unable to install or launch Classroom add-ons. Do not bypass Google's restriction if it appears. Add a synthetic Student and a test course for the full workflow.
2. In that domain, create a **private development Google Cloud project**. Enable the **Google Classroom API** and **Google Workspace Marketplace SDK**. Drive API and Drive scopes are not needed.
3. Configure OAuth consent and create a **Web application** OAuth client in the same Cloud project. Request only `https://www.googleapis.com/auth/userinfo.email` and `https://www.googleapis.com/auth/classroom.addons.teacher`. Add the exact callback `https://YOUR_HOST/auth/callback` as an authorized redirect URI. Configure the same scopes in OAuth consent and Marketplace SDK.
4. In Marketplace SDK, select the Classroom add-on integration. Set the **Attachment Setup URI** to `https://YOUR_HOST/classroom/attach`, and **Allowed Attachment URI Prefixes** to the intended HTTPS origin. Set the listing visibility to **private**, publish it for the test domain, and have the administrator allowlist/install it for the Teacher.
5. The prototype creates a content-type attachment with `teacherViewUri=https://YOUR_HOST/classroom/teacher` and `studentViewUri=https://YOUR_HOST/classroom/student`. It deliberately omits `studentWorkReviewUri`, grades, and submission APIs.

Google's configuration guide: https://developers.google.com/workspace/classroom/add-ons/developer-guides/project-configuration

### Attempting the personal-account test

1. Sign in to Classroom with the personal Google account and open or create a **synthetic test course**. Do not use real Student work.
2. During assignment creation, check whether **Add-ons** is available and whether the account can install a Classroom add-on. Capture the exact Google message if it is absent or denied. **Stop at this blocker**; a course existing in personal Classroom does not establish add-on eligibility.
3. Only if the account is eligible, continue the Cloud project/private listing steps above. Google documents private add-on development for a Workspace for Education domain and licensed test Teacher. Do not change the add-on into a public listing or a standalone website to bypass a personal-account restriction.

## Local process and HTTPS

Node.js 20.19+ is required. No `npm install` is needed. Supply the variables in `.env.example` **privately as process environment values**; this prototype does not read or write a `.env` file. `ADDON_PUBLIC_ORIGIN` must be the exact HTTPS origin used by OAuth and Marketplace. Start from this directory with `npm run start`. The process listens only on loopback at `ADDON_HOST:ADDON_PORT` (default `127.0.0.1:5184`). Use an approved HTTPS reverse proxy or access-controlled development tunnel to serve the configured public origin. Do not expose this prototype beyond loopback or configure a tunnel without authorization. A locally trusted HTTPS localhost proxy can be used for same-machine development.

The Google sign-in button opens a popup. After OAuth, the popup sends a short-lived in-memory session back to the iframe via same-origin `postMessage`. Browser popup or third-party storage policies may still need live testing in Classroom. The server keeps access tokens only in process memory, does not request refresh tokens, and requires new sign-in after restart or expiry. Do not place the client secret, downloaded OAuth JSON, tokens, or source files in Git or chat.

## Classroom test procedure

1. As the test Teacher, create a test assignment in the test course, click **Add-ons**, choose this private add-on, sign in to Google, and click **Attach Java Submission Tester**.
2. Open the attachment card's **Teacher View**. Sign in if asked. Download a synthetic `Main.java` from a Classroom Student submission using Classroom's normal interface, then choose it with the add-on's file picker.
3. Confirm the displayed filename, byte count, SHA-256, read-only source, and the **locally selected file** notice. Compare the hash/source to the known local test file. Verify invalid extension, empty, oversized, invalid UTF-8, and multiple-file attempts are rejected where the browser allows selection.
4. Record whether the file picker opens **inside the actual Classroom iframe** and whether the exact source appears. A test in an ordinary browser tab is not sufficient evidence. Record any Google license, install, OAuth, popup, or iframe error without sharing credentials, tokens, or student source.

## Known boundary

The live Classroom iframe and personal-account installation have **not** been tested. Google documents Education licensing for Classroom add-ons. If a personal account cannot install or launch this private add-on, stop and report the exact Google message. Do not describe this prototype as a verified Classroom integration until that test succeeds.
