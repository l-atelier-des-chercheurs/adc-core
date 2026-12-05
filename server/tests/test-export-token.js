// node --test server/tests/test-export-token.js
// the token that lets the PDF/PNG export browser read a non-public folder
// through `_public` (auth.js, Exporter.js)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

global.dev = global.dev || new Proxy({}, { get: () => () => {} });
const auth = require("../auth");

const PUBLI = "spaces/s1/projects/p/publications/x";
const check = (token, path_to_folder) =>
  auth.checkExportToken({ token, path_to_folder });

test("opens the exported folder and what it holds, nothing else", () => {
  const token = auth.createExportToken({ path_to_folder: PUBLI });

  assert.equal(check(token, PUBLI), true);
  assert.equal(check(token, PUBLI + "/sub/y"), true);

  // its parents, its siblings, other folders
  assert.equal(check(token, "spaces/s1"), false);
  assert.equal(check(token, "spaces/s1/projects/p"), false);
  assert.equal(check(token, "spaces/s1/projects/p/publications/x2"), false);
  assert.equal(check(token, "spaces/s1/projects/q"), false);
  assert.equal(check(token, "spaces/s2"), false);
  assert.equal(check(token, "authors/a"), false);
  assert.equal(check(token, ""), false);

  // `..` in a request: makePathFromReq joins it with path.join
  assert.equal(
    check(token, path.join(PUBLI, "..", "x2")),
    false
  );

  auth.revokeExportToken(token);
});

test("refused without the token, or with one that isn't a string", () => {
  const token = auth.createExportToken({ path_to_folder: PUBLI });
  assert.equal(check(undefined, PUBLI), false);
  assert.equal(check("", PUBLI), false);
  assert.equal(check("nope", PUBLI), false);
  assert.equal(check([token], PUBLI), false);
  auth.revokeExportToken(token);
});

test("each export has its own token, dead once revoked or expired", () => {
  const a = auth.createExportToken({ path_to_folder: PUBLI });
  const b = auth.createExportToken({ path_to_folder: PUBLI });
  assert.notEqual(a, b);

  auth.revokeExportToken(a);
  assert.equal(check(a, PUBLI), false);
  assert.equal(check(b, PUBLI), true);
  auth.revokeExportToken(b);

  const expired = auth.createExportToken({
    path_to_folder: PUBLI,
    expires_in_minutes: -1,
  });
  assert.equal(check(expired, PUBLI), false);
});

test("a token made without a folder opens nothing", () => {
  const token = auth.createExportToken({ path_to_folder: "" });
  assert.equal(check(token, ""), false);
  assert.equal(check(token, "spaces/s1"), false);
  auth.revokeExportToken(token);
});
