// node --test server/tests/test-password-change.js
// changing an account's password (PATCH /_api2/authors/<slug> with $password):
// whose sessions are closed, and that the new hash never goes out (api2.js
// _updateFolder, folder.js _hidePassword). Requests go through the real
// routes, without listening on a port.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const net = require("net");
const http = require("http");
const path = require("path");
const fs = require("fs-extra");
const express = require("express");

global.dev = global.dev || new Proxy({}, { get: () => () => {} });

const ADMIN = "authors/admin";
const B = "authors/b";

let dir, app, auth, utils, notifier;
const previous = {};

before(async () => {
  for (const k of ["pathToUserContent", "pathToCache", "settings", "appInfos"])
    previous[k] = global[k];

  dir = await fs.mkdtemp(path.join(os.tmpdir(), "adc-password-change-"));
  global.pathToUserContent = dir;
  global.pathToCache = path.join(dir, "_cache");
  global.appInfos = { version: "test" };
  global.settings = {
    deletedFolderName: "_bin",
    schema: {
      $folders: {
        authors: {
          $can_be_created_by: "everyone",
          fields: { name: { type: "string" } },
        },
      },
    },
  };

  utils = require("../utils");
  auth = require("../auth");
  notifier = require("../notifier");
  const api2 = require("../api2");

  const hash = (password) => utils.hashPassword({ password });
  for (const p of [ADMIN, B]) await fs.ensureDir(path.join(dir, p));
  await utils.saveMetaAtPath({ relative_path: ".", meta: { $admins: [ADMIN] } });
  await utils.saveMetaAtPath({
    relative_path: ADMIN,
    meta: { name: "admin", $password: await hash("admin-pw") },
  });
  await utils.saveMetaAtPath({
    relative_path: B,
    meta: { name: "b", $password: await hash("b-pw") },
  });

  // the hourly cleanup of expired tokens would keep the test running
  const setInterval = global.setInterval;
  global.setInterval = (...args) => setInterval(...args).unref();
  await auth.init();
  global.setInterval = setInterval;

  app = express();
  app.use((req, res, next) => {
    req.body = req._test_body;
    next();
  });
  api2.init(app);
});

after(async () => {
  for (const [k, v] of Object.entries(previous)) global[k] = v;
  await fs.remove(dir);
});

// one request through the routes; resolves when the response is sent, the
// folderUpdated events emitted with it (synchronously after) collected
function request({ method, url, body, token, token_path }) {
  return new Promise((resolve, reject) => {
    const events = [];
    const onEvent = function (room, content) {
      events.push({ event: this.event, room, content });
    };
    notifier.on("folderUpdated", onEvent);
    notifier.on("folderCreated", onEvent);

    const req = new http.IncomingMessage(new net.Socket());
    req.method = method;
    req.url = url;
    req.headers = {
      authorization: JSON.stringify({ token, token_path }),
      "content-type": "application/json",
    };
    req._test_body = body;

    const res = new http.ServerResponse(req);
    res.end = (chunk) => {
      const status = res.statusCode;
      // the events are emitted right after the response, in the same tick
      setImmediate(() => {
        notifier.off("folderUpdated", onEvent);
        notifier.off("folderCreated", onEvent);
        resolve({ status, body: chunk ? String(chunk) : "", events });
      });
      return res;
    };
    app(req, res, reject);
  });
}

// createAndStoreToken doesn't wait for tokens.json to be written: a second
// write is queued after it (write-file-atomic), so awaiting it waits for both
const login = async (path_to_folder) => {
  const token = await auth.createAndStoreToken({ path_to_folder });
  await auth.updateTokensFile();
  return token;
};
const isValid = (token, token_path) => {
  try {
    auth.checkTokenValidity({ token, token_path, purpose: "auth" });
    return true;
  } catch (err) {
    return false;
  }
};
const changePassword = ({ of, by, token, password }) =>
  request({
    method: "PATCH",
    url: "/_api2/" + of,
    body: { $password: password },
    token,
    token_path: by,
  });
const storedHash = async (path_to_folder) =>
  (await utils.readMetaFile(path_to_folder, "meta.txt")).$password;

test("an admin changing B's password signs out B, not the admin", async () => {
  const admin_current = await login(ADMIN);
  const admin_other = await login(ADMIN);
  const b_1 = await login(B);
  const b_2 = await login(B);

  const { status } = await changePassword({
    of: B,
    by: ADMIN,
    token: admin_current,
    password: "new-b-pw-1",
  });
  assert.equal(status, 200);

  assert.equal(isValid(b_1, B), false);
  assert.equal(isValid(b_2, B), false);
  assert.equal(isValid(admin_current, ADMIN), true);
  assert.equal(isValid(admin_other, ADMIN), true);
});

test("B changing their own password keeps only the current session", async () => {
  const b_current = await login(B);
  const b_other = await login(B);
  const admin = await login(ADMIN);

  const { status } = await changePassword({
    of: B,
    by: B,
    token: b_current,
    password: "new-b-pw-2",
  });
  assert.equal(status, 200);

  assert.equal(isValid(b_current, B), true);
  assert.equal(isValid(b_other, B), false);
  assert.equal(isValid(admin, ADMIN), true);
});

test("the new hash is neither in the response nor in folderUpdated", async () => {
  const admin = await login(ADMIN);
  const { status, body, events } = await changePassword({
    of: B,
    by: ADMIN,
    token: admin,
    password: "new-b-pw-3",
  });
  assert.equal(status, 200);

  const hash = await storedHash(B);
  assert.ok(hash && hash !== "_active");
  const [hash_part, salt_part] = hash.split(".");

  const { changed_data } = JSON.parse(body);
  assert.equal(changed_data.$password, "_active");

  const updated = events.filter((e) => e.event === "folderUpdated");
  // to authors/b and to authors
  assert.deepEqual(updated.map((e) => e.room).sort(), ["authors", B]);
  for (const { content } of updated)
    assert.equal(content.changed_data.$password, "_active");

  for (const out of [body, JSON.stringify(updated)]) {
    assert.ok(!out.includes(hash_part));
    if (salt_part) assert.ok(!out.includes(salt_part));
    assert.ok(!out.includes("new-b-pw-3"));
  }
});

test("nor in folderCreated, or in folders read by slugs", async () => {
  // after folderCreated, api2 updates the root's $folders_count: wait for it,
  // so that it doesn't write once the content folder is removed
  let onRootUpdated;
  const root_updated = new Promise((resolve) => {
    onRootUpdated = (room) => room === "." && resolve();
    notifier.on("folderUpdated", onRootUpdated);
  });

  const { status, body, events } = await request({
    method: "POST",
    url: "/_api2/authors/_create",
    body: { name: "c", $password: "c-pw" },
  });
  assert.equal(status, 200);
  await root_updated;
  notifier.off("folderUpdated", onRootUpdated);
  const { new_folder_slug } = JSON.parse(body);
  const C = "authors/" + new_folder_slug;
  const hash = await storedHash(C);
  assert.ok(hash && hash !== "_active");

  const created = events.filter((e) => e.event === "folderCreated");
  assert.equal(created.length, 1);
  assert.equal(created[0].content.meta.$password, "_active");
  assert.ok(!JSON.stringify(created).includes(hash.split(".")[0]));

  // as an admin: a new account is private
  const by_slugs = await request({
    method: "POST",
    url: "/_api2/authors/_getfolders",
    body: { folder_slugs: ["b", new_folder_slug], no_files: true },
    token: await login(ADMIN),
    token_path: ADMIN,
  });
  assert.equal(by_slugs.status, 200);
  const { folders } = JSON.parse(by_slugs.body);
  assert.equal(folders.length, 2);
  for (const f of folders) {
    assert.equal(f.$password, "_active");
    const stored = await storedHash(f.$path);
    assert.ok(!by_slugs.body.includes(stored.split(".")[0]));
  }
});
