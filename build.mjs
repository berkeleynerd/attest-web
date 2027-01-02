import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

const chromeManifest = JSON.parse(fs.readFileSync("src/extension/manifest.json", "utf8"));
for (const [outDir, firefox] of [["dist", false], ["dist-firefox", true]]) {
  fs.rmSync(outDir, {recursive: true, force: true});
  fs.cpSync("src/extension/icons", path.join(outDir, "icons"), {recursive: true});
  const pages = ["popup", "viewer"];
  for (const page of pages) {
    fs.mkdirSync(path.join(outDir, page), {recursive: true});
    for (const ext of ["html", "css"]) {
      const file = `${page}/${page}.${ext}`;
      fs.copyFileSync(path.join("src/extension", file), path.join(outDir, file));
    }
  }
  const manifest = firefox ? {
    ...chromeManifest,
    manifest_version: 2,
    background: {scripts: ["background.js"], persistent: true},
    browser_action: chromeManifest.action,
    permissions: [...chromeManifest.permissions, "webRequest", "webRequestBlocking", "webNavigation", "<all_urls>"],
    browser_specific_settings: {gecko: {id: "attest-web@idril.is", strict_min_version: "129.0"}},
  } : chromeManifest;
  if (firefox) {
    delete manifest.action;
    delete manifest.host_permissions;
    delete manifest.minimum_chrome_version;
  }
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  for (const entry of ["background", ...pages.map(page => `${page}/${page}`)]) {
    await esbuild.build({entryPoints: [`src/extension/${entry}.ts`], bundle: true,
      outfile: path.join(outDir, `${entry}.js`), format: "iife", target: ["es2022"]});
  }
}
console.log("Built Chrome: dist/; Firefox: dist-firefox/");
