#!/usr/bin/env node
/**
 * Verifies that package.json, src-tauri/Cargo.toml, and src-tauri/tauri.conf.json
 * declare the same version. Optionally checks that a git tag (`--tag vX.Y.Z` or
 * `--tag refs/tags/vX.Y.Z`) matches that version.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")

function readJsonVersion(relativePath) {
  const data = JSON.parse(readFileSync(resolve(root, relativePath), "utf8"))
  if (typeof data.version !== "string" || !data.version.trim()) {
    throw new Error(`${relativePath} is missing a string "version" field`)
  }
  return data.version.trim()
}

function readCargoVersion(relativePath) {
  const text = readFileSync(resolve(root, relativePath), "utf8")
  let inPackage = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith("[")) {
      inPackage = line === "[package]"
      continue
    }
    if (!inPackage) continue
    const match = /^version\s*=\s*"([^"]+)"/.exec(line)
    if (match) return match[1].trim()
  }
  throw new Error(`${relativePath} is missing [package].version`)
}

function parseTagArg(argv) {
  const index = argv.indexOf("--tag")
  if (index === -1) return null
  const value = argv[index + 1]
  if (!value) {
    throw new Error("--tag requires a value (e.g. --tag v0.1.0)")
  }
  return value.replace(/^refs\/tags\//, "")
}

const versions = [
  ["package.json", readJsonVersion("package.json")],
  ["src-tauri/Cargo.toml", readCargoVersion("src-tauri/Cargo.toml")],
  ["src-tauri/tauri.conf.json", readJsonVersion("src-tauri/tauri.conf.json")],
]

const expected = versions[0][1]
const mismatched = versions.filter(([, version]) => version !== expected)

if (mismatched.length > 0) {
  console.error("Version mismatch across manifest files:")
  for (const [file, version] of versions) {
    console.error(`  ${file}: ${version}`)
  }
  process.exit(1)
}

const tag = parseTagArg(process.argv.slice(2))
if (tag !== null) {
  const expectedTag = `v${expected}`
  if (tag !== expectedTag) {
    console.error(
      `Tag ${tag} does not match app version ${expected} (expected ${expectedTag})`
    )
    process.exit(1)
  }
  console.log(`Version ${expected} matches all manifests and tag ${tag}.`)
} else {
  console.log(`Version ${expected} matches across all manifests.`)
}
