const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const frontend = path.resolve(__dirname, "..");
const readJson = filename => JSON.parse(fs.readFileSync(path.join(frontend, "locales", filename), "utf8"));
const zh = readJson("zh-CN.json");
const en = readJson("en-US.json");
const zhManifest = JSON.parse(fs.readFileSync(path.join(frontend, "manifest.webmanifest"), "utf8"));
const enManifest = JSON.parse(fs.readFileSync(path.join(frontend, "manifest.en-US.webmanifest"), "utf8"));
assert.equal(zhManifest.lang, "zh-CN");
assert.equal(enManifest.lang, "en-US");

function flattenKeys(value, prefix = "") {
  return Object.entries(value).flatMap(([key, child]) => {
    const next = prefix ? `${prefix}.${key}` : key;
    return child && typeof child === "object" && !Array.isArray(child) ? flattenKeys(child, next) : [next];
  });
}

assert.deepEqual(flattenKeys(en.messages).sort(), flattenKeys(zh.messages).sort(), "message keys must match across locales");

const html = fs.readFileSync(path.join(frontend, "index.html"), "utf8");
const candidates = new Set();
for (const match of html.matchAll(/>([^<>]+)</g)) {
  const value = match[1].replace(/\s+/g, " ").trim();
  if (/[\u3400-\u9fff]/.test(value)) candidates.add(value);
}
for (const match of html.matchAll(/(?:placeholder|title|aria-label|data-placeholder)="([^"]+)"/g)) {
  if (/[\u3400-\u9fff]/.test(match[1])) candidates.add(match[1]);
}

const semanticText = new Set(
  [...html.matchAll(/data-i18n="([^"]+)"[^>]*>([^<>]*)</g)].map(match => match[2].trim()),
);
const intentionallyNative = new Set(["简体中文"]);
const missing = [...candidates].filter(value => !en.source[value] && !semanticText.has(value) && !intentionallyNative.has(value));
assert.deepEqual(missing, [], `untranslated static strings: ${missing.join(", ")}`);

for (const dynamicLabel of ["修改", "改名", "重命名地图", "重命名故事地图", "保存名称", "删除地图", "章节", "删卷", "新建章节", "删除章节", "删除故事卷", "批量删除", "完成"]) {
  assert.ok(en.source[dynamicLabel], `missing dynamic translation: ${dynamicLabel}`);
}
assert.equal(en.source["完成"], "Done", "the batch-selection completion label must be English");

console.log(`i18n catalogs OK: ${flattenKeys(en.messages).length} message keys, ${Object.keys(en.source).length} static translations`);
