# TODO

## Dependency update and `npm audit`

Started on 2026-11-17, then put aside. What was found:

### Audit

- **Root** (19 vulnerabilities, 14 high): almost all fixed only by a major version: `puppeteer` 25, `sharp` 0.35, `nodemailer` 10, `archiver` 8. `extractd` (optional) has no fix: it depends on a vulnerable `exiftool-vendored` and has no newer release.
- **`electron/`** (15 vulnerabilities, 1 critical: `tar`): `npm audit fix` handles `tar`, `undici` and `fast-uri` within range. `electron` itself needs 44.10+. What remains comes from `@electron/rebuild` → `node-gyp` → `tinyglobby` / `picomatch` and from `electron-builder` → `minimatch`, with no fix in their latest versions (npm suggests downgrades: ignore them).
- The root has no lockfile: to audit it, copy `package.json` elsewhere and run `npm install --package-lock-only` there first.

### Majors: what each one changes for us

| Package | Breaking change | Impact on adc-core |
|---|---|---|
| `archiver` 8 | ESM, exports classes | Replace `archiver("zip", opts)` with `new ZipArchive(opts)` (`const { ZipArchive } = require("archiver")`) in `server/downloads.js` (×3) and `server/utils/path-utils.js` |
| `puppeteer` 25 | ESM only; `executablePath()` / `defaultArgs()` return a Promise | `require("puppeteer").launch` still works on Node 24. We only read `PUPPETEER_EXECUTABLE_PATH`, never call `executablePath()`. A new Chrome must be downloaded |
| `sharp` 0.35 | `limitInputChannels` default 5, removed deprecated options, no `install` script | None of the removed options are used. Remove `sharp` from the `allowScripts` list in the README |
| `nodemailer` 10 (8, 9) | `NoAuth` → `ENOAUTH`; TLS checked when fetching remote content | Neither used. `require()` shape unchanged |
| `sharedb` 8 (6, 7) | Bare json0 ops rejected; multi-channel queries no longer polled | We use `rich-text`, not json0. Check that the apps' sharedb client still works with the server |
| `electron-store` 12 | Requires Electron 35+, `conf` 16 | `electron/main.js` already uses `.default` and simple string keys. Test in Electron |
| `write-file-atomic` 8 | Node `^22.22.2 \|\| ^24.15.0 \|\| >=26` | Fine with Node 24.22.1 |
| `undici` 8 | Dispatcher v2 | **Do not upgrade**: a `new Agent()` from undici 8 passed to Node 24's built-in `fetch` fails (`invalid onRequestStart method`). Stay on the latest 7.x |

### Electron and Node

- Done: Electron 44.10.1 (Node 24.22.1, matches `.nvmrc`; 44.9.0 embedded 24.22.0, below the 24.22.1 required since 0.2.2).
- 44.10.2 and later embed Node 24.22.2+: it would also mean moving `.nvmrc` and `engines.node` to 24.22.2, here and in every app.

### Before releasing

- `npm test`, then load the server modules as CI does.
- Try by hand in an app: ZIP download (archiver), PDF / PNG export and thumbnails (puppeteer), image import (sharp), collaborative editing (sharedb), sending a mail (nodemailer), choosing a content folder in Electron (electron-store).
- CHANGELOG entry, and an update to the `allowScripts` section of the README.

## Private folders: hidden from the list, the rooms and the events

Noted on 2026-11-24, needed by Les Cahiers du Studio before opening its pilot instance to other people (its plan: `TODO-fin-novembre.md`, section 1). A private folder must show neither its title nor its content to anyone who can't see it, through the API or the sockets. Today:

- **The list leaks.** `GET /_api2/<type>` returns every folder, private ones included (title, description, cover): the `// todo` in `_getFolders`. Opening a private folder is protected (`_restrictIfPrivate`); listing it is not.
- **The rooms leak.** `joinRoom` checks nothing (the `// todo` in `server/sockets.js`): anyone can join `content/cahiers/<slug>` of a private folder and receive its `fileCreated`, `fileUpdated`…
- **The type's room leaks.** `folderCreated` / `folderUpdated` / `folderRemoved` are sent to the whole room of the type (`cahiers`), private folders included.
- **`_public` leaks without a general password.** `GET …/<folder>/_public` only refuses a folder that isn't `$public` when the instance has a `general_password` (`_getPublicFolder`): without one, it sends any folder with its files (`embed_source`), private ones included, to anyone. It should apply the same rule (`canSeeFolder`), the export token aside.

Proposal, on the model of the presence (`sendPresence` / `getPresenceFor`), which already sends each socket what it may see. Every socket has its `token_path`, checked when it connects, and the apps reconnect when someone logs in or out.

- [ ] **One rule**, `canSeeFolder(meta, token_path)`: the folder is public, or `token_path` is one of its admins or contributors, or an instance admin. Used for the list, the rooms and the events.
- [ ] **List**: `_getFolders` only returns what the requester can see.
- [ ] **`_public`**: refuses a folder the requester can't see, general password or not; the export token (`checkExportToken`) still opens the exported folder.
- [ ] **Rooms**: `joinRoom` refuses a private folder's room to whoever can't see it (check the token first, as `_restrictIfPrivate` does).
- [ ] **Events of the type's room, sent socket by socket.** Compare what the socket saw before the change and after it:
  - saw it, still does → `folderUpdated` (`changed_data`), as today;
  - didn't, now does (made public, or added as a contributor) → `folderCreated` with the full meta;
  - did, no longer does → `folderRemoved`;
  - didn't, still doesn't → nothing.

  To know "before", the PATCH route reads `$status`, `$admins` and `$contributors` before updating (the meta is cached). `folderCreated` and `folderRemoved` follow the same rule: a folder created private is only announced to those who can see it.
- [ ] **The folder's own room**: whoever loses access (folder made private, contributor removed) leaves the room (`socketsLeave`) and gets `folderRemoved`.
- [ ] Tests: filtered list, refused room, the four transitions.
- [ ] A minor version, no API change: do•doc gets the same fix.

## Signup password checked on the server

Noted on 2026-11-24. The instance's `signup_password` is only checked in the browser: the server sends its hash to the apps (`signup_password_hashed`, a 32-bit `hashCode`), and do•doc's `CreateAuthor.vue` compares it before showing the form. `POST /_api2/authors` itself doesn't ask for it (`$can_be_created_by: "everyone"`): anyone can create an account straight through the API, and a 32-bit hash is quickly brute-forced.

- [ ] `_createFolder` on `authors` (or any type whose creation is open to everyone, when the instance has a `signup_password`): require the submitted signup password, compared with `_isSameSecret`, and answer `submitted_signup_password_is_wrong` otherwise.
- [ ] Stop sending `signup_password_hashed`; send `has_signup_password` instead. do•doc then sends the password with the creation instead of checking it itself (its error message stays the same).
- [ ] Also check: can whoever creates an author set fields they shouldn't (`$admins`, `$contributors`, `$status`) on it?
- [ ] Les Cahiers du Studio's signup form (`client-vue3/src/components/LoginModal.vue`, 2026-11-24) checks the code against `signup_password_hashed` like do•doc: once the server checks it, send the code with the creation and drop its `hashCode`.
- [ ] **Unique fields compare as written**: "Louis" and "louis", or two emails differing in case, are both accepted (`checkFieldUniqueness`). Compare names and emails case-insensitively (Les Cahiers lowercases emails before sending them, meanwhile).
- [ ] **Limit login attempts per account.** `POST …/_login` only goes through the global `slowDown` (60 requests a minute per IP, then up to 1 s of delay): parallel requests aren't slowed down, nothing locks an account after failures, and account names are public (the login list). E.g. 10 failed attempts per account in 15 minutes, then refuse with `too_many_attempts` for a while (and per IP too). Les Cahiers asks for passwords of at least 6 characters; short passwords stay guessable until this is done.
- [ ] **Authors' emails are public.** `email` is an ordinary schema field: `GET /_api2/authors` sends every author's email to any visitor (Les Cahiers' login window loads that list for everyone). Only the author and instance admins should see it. Needed before asking for an email at signup (password recovery). Asked again by Les Cahiers on 2026-12-17: its instance admins now have an accounts list (`AccountsModal.vue`), which shows emails and should keep doing so.
  - A generic schema option rather than code for `authors`, e.g. `"email": { "type": "string", "unique": true, "readable_by": "self_and_admins" }` (`"private": true` reads like `$status: "private"`). "self": the token's path is the folder's.
  - One filter on the way out, as 0.2.16 did for `$password`, applied to every output: `GET` of a list and of a folder, `_getfolders`, the answers of create and update. Unlike `$password`, it depends on who asks, so it needs the request's token: in `api2.js`, not in `folder.js`. The folders' cache keeps the fields: filter on output, never on storage.
  - Sockets: events go as they are to a whole room, filtering per recipient would be costly. Never broadcast these fields in `folderCreated` / `folderUpdated`: the author and admins get them over HTTP.
  - Known limit: with `unique: true`, the "already used" error at signup tells that an email exists. Minor, to keep in mind (or answer the same as a success, once signup sends a confirmation email).

## Client: catching up after a disconnection

Noted on 2026-11-19, from Les Cahiers du Studio v3. The code is in the apps' client, not in this repository: dodoc's `client/src/adc-core/api.js` (`rejoinRooms`, `refreshStoreForRoom`, `markAllStoreStale`). Les Cahiers already does both points below, in `client-vue3/src/stores/content.js` (`refresh`).

- **Rejoin the room, then fetch.** `rejoinRooms` fetches a room, then emits `joinRoom`. A change broadcast between the server's answer and the join is lost. Joining first, then fetching, leaves no gap: an event that is also in the fetched content is applied twice, which is harmless.
- **Also fetch when the tab comes back.** After a phone's sleep, Socket.IO only notices the dead connection once its ping fails: up to about 45 s with the defaults (`pingInterval` 25 s + `pingTimeout` 20 s). Until then the page shows stale content while saying it is connected. On `visibilitychange`, if the tab was hidden for more than 30 s, fetch every subscribed room again, even if the socket looks connected.
- Also worth it: fetch the rooms in parallel rather than one after the other, and run one catch-up at a time (a reconnection and a return to the tab often come together).

## Optimize: replace the original on the server

Noted on 2026-11-19, asked by Les Cahiers du Studio v3: its media window has a "Convertir" button for videos and sounds browsers can't all play (a `.MOV`, `.amr`…). It runs the `optimize_media` task through `_optimize`, then the new media takes the original's place: the client removes the original once `taskEnded` says `completed` (`client-vue3/src/components/MediaModal.vue`, `convert`; `client-vue3/src/stores/content.js`, `convertFile`).

- **The problem.** The conversion runs on the server and ends even if the tab is closed, but removing the original depends on the tab: closed too early, the cahier keeps both medias. Les Cahiers works around it with a notification that can't be closed and the browser's `beforeunload` question, asking not to close or reload the tab.
- **Proposal.** A `replace_original: true` instruction for `optimize_media`: once the new file is added (`file.addFileToFolder`, which already copies the meta with `getCopyableMediaMeta`), the server removes the original (media, meta and thumbs) and emits `fileCreated` then `fileRemoved`, so that no tab is needed and no duplicate is left. The `taskEnded` message could also give the original's path, for clients to follow the new media (Les Cahiers moves its window to it). Useful for do•doc too.
- **To decide.** The converted file gets another name (`.MOV` → `.mp4`), so another path: anything pointing to the original by its path (another media, a publication, an export) breaks, replaced automatically or not. Nothing does in Les Cahiers for now; check do•doc's publications.
- Once released, Les Cahiers drops its client-side removal, the `beforeunload` question, and the "don't close this tab" wording (the progress notification stays).
- **Less needed since uploads copy H.264 + AAC videos into an MP4** (`_remuxUploadedVideo`, see CHANGELOG): an iPhone video picked from the photo library no longer needs converting. What still does: HEVC (an iPhone video sent through Files), other codecs, sounds, and medias uploaded before. Still worth doing for those, as their conversion is a real encoding, minutes long on a Raspberry Pi.
- **Not done at upload, on purpose:** encoding (HEVC…) while the upload request waits. Too slow on a Raspberry Pi; it stays on demand.
