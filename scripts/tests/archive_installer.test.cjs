const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { archiveInstallers } = require("../archive_installer.cjs");

function createFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-installer-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceDir = path.join(root, "nsis");
  const outputDir = path.join(root, "installers");
  fs.mkdirSync(sourceDir);
  const filename = "leeroboer_0.2.4_x64-setup.exe";
  const source = path.join(sourceDir, filename);
  fs.writeFileSync(source, "first build");
  const archive = () => archiveInstallers({
    sourceDir, outputDir, productName: "leeroboer", version: "0.2.4",
    now: new Date(2026, 11, 8, 22, 30, 45, 123),
  });
  return { sourceDir, outputDir, filename, source, archive };
}

test("archives a timestamped installer without removing the build output", t => {
  const { source, archive } = createFixture(t);
  const [destination] = archive();
  assert.equal(path.basename(destination), "leeroboer_0.2.4_x64_20261208-223045-123-setup.exe");
  assert.equal(fs.readFileSync(destination, "utf8"), "first build");
  assert.equal(fs.readFileSync(source, "utf8"), "first build");
});

test("repeated builds preserve old installers even with identical timestamps", t => {
  const { source, archive } = createFixture(t);
  const [first] = archive();
  fs.writeFileSync(source, "second build");
  const [second] = archive();
  const [third] = archive();
  assert.equal(new Set([first, second, third]).size, 3);
  assert.equal(fs.readFileSync(first, "utf8"), "first build");
  assert.equal(fs.readFileSync(second, "utf8"), "second build");
  assert.ok(second.endsWith("-123-1-setup.exe"));
  assert.ok(third.endsWith("-123-2-setup.exe"));
});

test("ignores old versions, other applications and non-installer files", t => {
  const { sourceDir, outputDir, archive } = createFixture(t);
  for (const filename of ["leeroboer_0.2.3_x64-setup.exe", "other_0.2.4_x64-setup.exe", "leeroboer_0.2.4_x64.exe"]) {
    fs.writeFileSync(path.join(sourceDir, filename), "ignore");
  }
  fs.mkdirSync(path.join(sourceDir, "leeroboer_0.2.4_arm64-setup.exe"));
  assert.equal(archive().length, 1);
  assert.equal(fs.readdirSync(outputDir).length, 1);
});

test("fails instead of delivering a stale installer when the current build is missing", t => {
  const { source, sourceDir, outputDir, archive } = createFixture(t);
  fs.unlinkSync(source);
  fs.writeFileSync(path.join(sourceDir, "leeroboer_0.2.3_x64-setup.exe"), "old build");
  assert.throws(archive, /未找到当前版本/);
  assert.equal(fs.existsSync(outputDir), false);
});