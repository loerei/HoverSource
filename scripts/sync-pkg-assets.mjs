#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const pkgDir = process.cwd();

const args = process.argv.slice(2);
const mode = args[0];
const includeReadme = args.includes("--readme");

const targets = ["LICENSE", ...(includeReadme ? ["README.md"] : [])];

if (mode === "copy") {
  for (const filename of targets) {
    const src = path.join(repoRoot, filename);
    const dest = path.join(pkgDir, filename);
    if (!fs.existsSync(src)) {
      console.error(`[sync-pkg-assets] Missing root file: ${src}`);
      process.exit(1);
    }
    fs.copyFileSync(src, dest);
  }
} else if (mode === "clean") {
  for (const filename of targets) {
    const dest = path.join(pkgDir, filename);
    if (fs.existsSync(dest)) {
      fs.unlinkSync(dest);
    }
  }
} else {
  console.error("Usage: node sync-pkg-assets.mjs <copy|clean> [--readme]");
  process.exit(1);
}
