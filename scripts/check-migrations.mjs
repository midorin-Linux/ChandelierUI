#!/usr/bin/env node
/**
 * Ensures SQLite migration files that already shipped in the latest `v*` tag
 * have not been modified, deleted, or renamed. Adding new migration files is
 * always allowed. Exits 0 before the first `v*` tag exists.
 */

import { execFileSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")

function git(args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

const tagsOutput = git(["tag", "-l", "v*", "--sort=-v:refname"])
const tags = tagsOutput ? tagsOutput.split(/\r?\n/).filter(Boolean) : []

if (tags.length === 0) {
  console.log(
    "No v* release tag found yet; skipping migration immutability check."
  )
  process.exit(0)
}

const latestTag = tags[0]
const diffOutput = git([
  "diff",
  "--name-status",
  "--diff-filter=MDTR",
  `${latestTag}..HEAD`,
  "--",
  "src-tauri/migrations/",
])

if (diffOutput) {
  console.error(
    `Published migration files must not be edited, renamed, or deleted after ${latestTag}:`
  )
  for (const line of diffOutput.split(/\r?\n/)) {
    console.error(`  ${line}`)
  }
  console.error(
    "Add a new migration file under src-tauri/migrations/ for schema changes instead."
  )
  process.exit(1)
}

console.log(`Migration files published in ${latestTag} are unchanged in HEAD.`)
