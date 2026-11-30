#!/usr/bin/env node
/**
 * Generates the GitHub release body for a tag from git history and
 * .github/release-notes-template.md.
 *
 * The change list comes from the first-parent history between the previous
 * `v*` tag and the release ref:
 * - Each "Merge pull request #N from owner/branch" commit becomes one entry,
 *   titled with the pull request title (the merge commit's first body line).
 *   The subjects of the commits it merged are listed under it in the
 *   collapsible details section.
 * - Commits pushed directly to master become entries of their own.
 * - Pull requests from `release/*` and `dependabot/*` branches are left out.
 *
 * Usage:
 *   node scripts/generate-release-notes.mjs --tag v0.1.2 [--repo owner/name]
 *     [--ref <commit-ish>] [--attestation-url <url>] [--output <file>]
 *
 * --ref defaults to the tag if it exists, otherwise HEAD (for dry runs before
 * the tag is created). --repo defaults to $GITHUB_REPOSITORY.
 */

import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const templatePath = resolve(root, ".github/release-notes-template.md")

const SKIPPED_BRANCH_PREFIXES = ["release/", "dependabot/"]
const FIELD = "\x1f"
const RECORD = "\x1e"

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${key}`)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Missing value for ${key}`)
    }
    args[key.slice(2)] = value
    i++
  }
  return args
}

function git(...args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
}

function tryGit(...args) {
  try {
    return git(...args).trim()
  } catch {
    return null
  }
}

function escapeMarkdown(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function readLog(range, extraArgs) {
  const out = git(
    "log",
    ...extraArgs,
    `--format=%H${FIELD}%P${FIELD}%s${FIELD}%b${RECORD}`,
    range
  )
  return out
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record.trim())
    .map((record) => {
      const [hash, parents, subject, body] = record.split(FIELD)
      return {
        hash,
        parents: parents.split(" ").filter(Boolean),
        subject: subject.trim(),
        body: (body ?? "").trim(),
      }
    })
}

function collectChanges(previousTag, ref) {
  const range = previousTag ? `${previousTag}..${ref}` : ref
  const commits = readLog(range, ["--first-parent", "--reverse"])
  const changes = []

  for (const commit of commits) {
    const pr = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(
      commit.subject
    )
    if (pr && commit.parents.length === 2) {
      const [, number, branch] = pr
      if (SKIPPED_BRANCH_PREFIXES.some((prefix) => branch.startsWith(prefix)))
        continue
      const title = commit.body.split("\n")[0].trim() || branch
      const merged = readLog(`${commit.parents[0]}..${commit.parents[1]}`, [
        "--no-merges",
        "--reverse",
      ]).map((c) => c.subject)
      changes.push({ title, number, commits: merged })
      continue
    }
    if (commit.parents.length > 1 || commit.subject.startsWith("Merge "))
      continue
    changes.push({ title: commit.subject, number: null, commits: [] })
  }
  return changes
}

function formatTitle(change) {
  const title = escapeMarkdown(change.title)
  return change.number ? `${title} (#${change.number})` : title
}

function renderChanges(changes) {
  if (changes.length === 0)
    return "- Maintenance release with no user-facing changes."
  return changes.map((change) => `- ${formatTitle(change)}`).join("\n")
}

function renderDetails(changes) {
  if (changes.length === 0) return "No changes."
  return changes
    .map((change) => {
      const lines = [`**${formatTitle(change)}**`]
      // A single commit whose subject repeats the title adds nothing.
      const commits = change.commits.filter(
        (subject) => subject !== change.title
      )
      if (commits.length > 0) {
        lines.push(
          "",
          ...commits.map((subject) => `- ${escapeMarkdown(subject)}`)
        )
      }
      return lines.join("\n")
    })
    .join("\n\n")
}

function render(template, values) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
    if (!(key in values))
      throw new Error(`Unknown template placeholder: ${match}`)
    return values[key]
  })
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const tag = args.tag
  if (!tag || !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
    throw new Error("--tag vX.Y.Z is required")
  }
  const repo = args.repo ?? process.env.GITHUB_REPOSITORY
  if (!repo)
    throw new Error("--repo owner/name or $GITHUB_REPOSITORY is required")

  const ref =
    args.ref ??
    (tryGit("rev-parse", "--verify", "--quiet", `${tag}^{commit}`)
      ? tag
      : "HEAD")
  const previousTag = tryGit(
    "describe",
    "--tags",
    "--abbrev=0",
    "--match",
    "v[0-9]*",
    "--exclude",
    tag,
    ref
  )

  const changes = collectChanges(previousTag, ref)
  const fullChangelog = previousTag
    ? `Full changelog: [${previousTag}...${tag}](https://github.com/${repo}/compare/${previousTag}...${tag})`
    : `Full history: [${tag}](https://github.com/${repo}/commits/${tag})`
  const attestation = args["attestation-url"]
    ? `**Attestations:**\n\n- ${args["attestation-url"]}\n\n`
    : ""

  const notes = render(readFileSync(templatePath, "utf8"), {
    VERSION: tag.slice(1),
    TAG: tag,
    REPO: repo,
    CHANGES: renderChanges(changes),
    DETAILS: renderDetails(changes),
    FULL_CHANGELOG: fullChangelog,
    ATTESTATIONS: attestation,
  })

  if (args.output) {
    writeFileSync(args.output, notes)
  } else {
    process.stdout.write(notes)
  }
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
