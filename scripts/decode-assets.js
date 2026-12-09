const fs = require("fs"), path = require("path");
const manifest = JSON.parse(fs.readFileSync("assets.base64/manifest.json", "utf8"));
for (const a of manifest) {
  const b64 = a.parts.map(p => fs.readFileSync(p, "utf8").replace(/\s+/g, "")).join("");
  fs.mkdirSync(path.dirname(a.out), { recursive: true });
  fs.writeFileSync(a.out, Buffer.from(b64, "base64"));
}
fs.rmSync("assets.base64", { recursive: true, force: true });
fs.rmSync("scripts/decode-assets.js", { force: true });
fs.rmSync(".github/workflows/restore-assets.yml", { force: true });
fs.rmSync("scripts", { recursive: true, force: true });
