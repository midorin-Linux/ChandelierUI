#!/usr/bin/env node
/**
 * Generates THIRD_PARTY_LICENSES.txt combining:
 *   1. Rust dependencies via `cargo about generate` (configured by src-tauri/about.toml & about.hbs)
 *   2. Production frontend dependencies via `pnpm licenses list --prod --json`
 *
 * Output defaults to `src-tauri/resources/THIRD_PARTY_LICENSES.txt` so Tauri
 * bundles it automatically via `bundle.resources`.
 */

import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const defaultOutput = resolve(
  root,
  "src-tauri",
  "resources",
  "THIRD_PARTY_LICENSES.txt"
)

function parseOutputArg(argv) {
  const index = argv.indexOf("--output")
  if (index === -1) return defaultOutput
  const value = argv[index + 1]
  if (!value) {
    throw new Error("--output requires a file path")
  }
  return resolve(root, value)
}

function run(command, args, hint) {
  const isWinPnpm = process.platform === "win32" && command === "pnpm"
  const exe = isWinPnpm ? process.env.ComSpec || "cmd.exe" : command
  const exeArgs = isWinPnpm ? ["/d", "/s", "/c", "pnpm", ...args] : args
  try {
    return execFileSync(exe, exeArgs, {
      cwd: root,
      encoding: "utf8",
      // Large license outputs can exceed Node's default 1 MiB buffer.
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (error) {
    if (error && error.code === "ENOENT") {
      throw new Error(`Required tool "${command}" was not found. ${hint}`)
    }
    const stderr = error?.stderr?.toString()?.trim()
    throw new Error(
      `Command failed: ${command} ${args.join(" ")}${stderr ? `\n${stderr}` : ""}`
    )
  }
}

function generateRustSection() {
  // cargo-about refuses to pipe stdout when invoked under PowerShell; write to a temp file via -o.
  const workDir = mkdtempSync(join(tmpdir(), "chandelier-about-"))
  const outFile = join(workDir, "rust-licenses.txt")
  try {
    run(
      "cargo",
      [
        "about",
        "generate",
        "--locked",
        "--config",
        "src-tauri/about.toml",
        "--manifest-path",
        "src-tauri/Cargo.toml",
        "-o",
        outFile,
        "src-tauri/about.hbs",
      ],
      "Install cargo-about with: cargo install cargo-about --locked"
    )
    return readFileSync(outFile, "utf8").replace(/\r\n/g, "\n").trim()
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

const LICENSE_FILE_PATTERN =
  /^(licen[cs]e|copying|notice)(\.(txt|md|markdown))?$/i

function readPackageLicenseText(packageDir) {
  if (!packageDir || !existsSync(packageDir)) return null
  let entries
  try {
    entries = readdirSync(packageDir, { withFileTypes: true })
  } catch {
    return null
  }
  const candidates = entries
    .filter((entry) => entry.isFile() && LICENSE_FILE_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))

  // Prefer LICENSE* over NOTICE*.
  const preferred =
    candidates.find((name) => /^licen[cs]e|^copying/i.test(name)) ??
    candidates[0]
  if (!preferred) return null

  const text = readFileSync(join(packageDir, preferred), "utf8")
    .replace(/\r\n/g, "\n")
    .trim()
  return text || null
}

function generateNpmSection() {
  const raw = run(
    "pnpm",
    ["licenses", "list", "--prod", "--json"],
    "Install pnpm matching package.json packageManager."
  )
  const groupedByLicense = JSON.parse(raw)

  /** @type {Array<{name: string, version: string, license: string, author: string, homepage: string, text: string | null}>} */
  const packages = []

  for (const [licenseKey, items] of Object.entries(groupedByLicense)) {
    if (!Array.isArray(items)) continue
    for (const item of items) {
      const versions =
        Array.isArray(item.versions) && item.versions.length > 0
          ? item.versions
          : ["unknown"]
      const paths = Array.isArray(item.paths) ? item.paths : []
      for (let i = 0; i < versions.length; i += 1) {
        const version = versions[i]
        const dir = paths[i] ?? paths[0] ?? null
        packages.push({
          name: item.name ?? "unknown",
          version,
          license: item.license || licenseKey,
          author: item.author || "",
          homepage: item.homepage || "",
          text: readPackageLicenseText(dir),
        })
      }
    }
  }

  packages.sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)
  )

  // Deduplicate identical license texts while preserving unique copyright notices.
  /** @type {Map<string, {license: string, text: string, packages: typeof packages}>} */
  const byText = new Map()
  /** @type {typeof packages} */
  const withoutText = []

  for (const pkg of packages) {
    if (!pkg.text) {
      withoutText.push(pkg)
      continue
    }
    const existing = byText.get(pkg.text)
    if (existing) {
      existing.packages.push(pkg)
    } else {
      byText.set(pkg.text, {
        license: pkg.license,
        text: pkg.text,
        packages: [pkg],
      })
    }
  }

  const lines = [
    "Frontend Production Dependencies (npm / pnpm)",
    "=============================================",
    "",
  ]

  const textGroups = [...byText.values()].sort(
    (a, b) =>
      a.license.localeCompare(b.license) ||
      a.packages[0].name.localeCompare(b.packages[0].name)
  )

  for (const group of textGroups) {
    lines.push("-".repeat(80))
    lines.push(`License: ${group.license}`)
    lines.push("Used by:")
    for (const pkg of group.packages) {
      const meta = [pkg.author, pkg.homepage].filter(Boolean).join(" — ")
      lines.push(`  - ${pkg.name} ${pkg.version}${meta ? ` (${meta})` : ""}`)
    }
    lines.push("")
    lines.push(group.text)
    lines.push("")
  }

  if (withoutText.length > 0) {
    lines.push("-".repeat(80))
    lines.push(
      "Packages without an embedded license file (declared SPDX metadata):"
    )
    for (const pkg of withoutText) {
      const meta = [pkg.license, pkg.author, pkg.homepage]
        .filter(Boolean)
        .join(" — ")
      lines.push(`  - ${pkg.name} ${pkg.version} (${meta})`)
    }
    lines.push("")
  }

  return lines.join("\n").trim()
}

const outputPath = parseOutputArg(process.argv.slice(2))
const rustSection = generateRustSection()
const npmSection = generateNpmSection()

const document = [
  "Chandelier UI — Third-Party Software Licenses",
  "=============================================",
  "",
  "Chandelier UI itself is licensed under the Apache License, Version 2.0.",
  "This file lists the open-source licenses for third-party Rust and frontend",
  "production dependencies bundled with Chandelier UI.",
  "",
  rustSection,
  "",
  npmSection,
  "",
].join("\n")

mkdirSync(dirname(outputPath), { recursive: true })
writeFileSync(outputPath, document, "utf8")
console.log(`Wrote third-party licenses to ${outputPath}`)
