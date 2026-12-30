#!/usr/bin/env bun
// Regenerate the licence tables in LICENCES.md from the licence fields of
// the installed packages. Run from repo root: bun scripts/licences.ts
// Reads agent/package.json + controller/package.json (dependencies and
// devDependencies) and each <pkg>/node_modules/<name>/package.json.
// No licence name is invented: a package without a licence field prints
// "no licence field in package.json".

import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function licenceText(pkg: any): string {
  const raw = pkg?.license ?? pkg?.licenses ?? null;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (Array.isArray(raw) && raw.length) {
    const names = raw.map((e: any) => (typeof e === "string" ? e : e?.type ?? e?.name)).filter(Boolean);
    if (names.length) return names.join(", ");
  }
  if (raw && typeof raw === "object") {
    const name = raw.type ?? raw.name;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return "no licence field in package.json";
}

for (const dir of ["agent", "controller"]) {
  const manifest = JSON.parse(await Bun.file(join(ROOT, dir, "package.json")).text());
  const deps = [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})].sort();
  console.log("## " + dir + " (" + (manifest.name ?? dir) + ")");
  console.log("");
  console.log("| Package | Version (installed) | Licence (package.json field) |");
  console.log("| --- | --- | --- |");
  for (const name of deps) {
    let version = "not installed";
    let licence = "no licence field in package.json";
    try {
      const installed = JSON.parse(await Bun.file(join(ROOT, dir, "node_modules", name, "package.json")).text());
      version = installed.version ?? "not installed";
      licence = licenceText(installed);
    } catch { /* keep the no-field wording */ }
    console.log("| " + name + " | " + version + " | " + licence + " |");
  }
  console.log("");
}