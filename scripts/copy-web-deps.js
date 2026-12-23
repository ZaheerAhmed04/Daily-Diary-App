const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const assets = path.join(root, "www", "assets");
const files = [
  ["node_modules", "jspdf", "dist", "jspdf.umd.min.js"],
  ["node_modules", "jspdf-autotable", "dist", "jspdf.plugin.autotable.min.js"]
];

fs.mkdirSync(assets, { recursive: true });
for (const parts of files) {
  const source = path.join(root, ...parts);
  const destination = path.join(assets, path.basename(source));
  if (!fs.existsSync(source)) {
    throw new Error(`Missing PDF dependency bundle: ${source}. Run npm install first.`);
  }
  fs.copyFileSync(source, destination);
}
