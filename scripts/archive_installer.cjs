const fs = require("node:fs");
const path = require("node:path");

function archiveInstallers({ sourceDir, outputDir, productName, version, now = new Date() }) {
  const prefix = `${productName}_${version}_`;
  const installers = fs.readdirSync(sourceDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.startsWith(prefix) && entry.name.endsWith("-setup.exe"))
    .map(entry => entry.name);
  if (!installers.length) throw new Error(`未找到当前版本 ${version} 的 NSIS 安装包：${sourceDir}`);

  const pad = (value, length = 2) => String(value).padStart(length, "0");
  const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
  fs.mkdirSync(outputDir, { recursive: true });
  return installers.map(filename => {
    const stem = filename.slice(0, -"-setup.exe".length);
    for (let attempt = 0; ; attempt += 1) {
      const suffix = attempt ? `-${attempt}` : "";
      const destination = path.join(outputDir, `${stem}_${timestamp}${suffix}-setup.exe`);
      try {
        fs.copyFileSync(path.join(sourceDir, filename), destination, fs.constants.COPYFILE_EXCL);
        return destination;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
  });
}

if (require.main === module) {
  try {
    const root = path.resolve(__dirname, "..");
    const config = JSON.parse(fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
    const archived = archiveInstallers({
      sourceDir: path.join(root, "src-tauri", "target", "release", "bundle", "nsis"),
      outputDir: path.join(root, "installers"),
      productName: config.productName,
      version: config.version,
    });
    for (const filename of archived) console.log(`独立安装包已生成（保留旧包）：${filename}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { archiveInstallers };