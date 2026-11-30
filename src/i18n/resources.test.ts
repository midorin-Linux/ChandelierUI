import assert from "node:assert/strict"
import { test } from "node:test"
import { languages, resources } from "./resources.ts"
import { resolveLanguage } from "./language.ts"

type Tree = { [key: string]: string | Tree }

/** `key → text` for every string, with nested keys joined by dots. */
function flatten(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === "string") out.set(path, value)
    else for (const entry of flatten(value, path)) out.set(...entry)
  }
  return out
}

// Languages differ in plural forms (English has _one/_other, Japanese only _other).
const PLURAL = /_(zero|one|two|few|many|other)$/
const base = (key: string) => key.replace(PLURAL, "")
const variables = (text: string) =>
  [...text.matchAll(/{{\s*([\w.]+)/g)].map((m) => m[1]).sort()
const tags = (text: string) =>
  [...text.matchAll(/<\/?(\w+)>/g)].map((m) => m[0]).sort()

const english = Object.fromEntries(
  Object.entries(resources.en).map(([ns, tree]) => [ns, flatten(tree)])
)

test("every language lists a bundled resource and vice versa", () => {
  assert.deepEqual(
    languages.map(({ code }) => code).sort(),
    Object.keys(resources).sort()
  )
})

for (const [language, namespaces] of Object.entries(resources)) {
  test(`${language} has the same keys, variables and tags as English`, () => {
    assert.deepEqual(
      Object.keys(namespaces).sort(),
      Object.keys(english).sort()
    )
    for (const [ns, tree] of Object.entries(namespaces)) {
      const source = english[ns]
      const translated = flatten(tree as Tree)
      const sourceKeys = new Set([...source.keys()].map(base))
      const translatedKeys = new Set([...translated.keys()].map(base))
      assert.deepEqual(
        [...translatedKeys].sort(),
        [...sourceKeys].sort(),
        `${language}/${ns}`
      )
      for (const [key, text] of translated) {
        const original =
          source.get(key) ?? source.get(`${base(key)}_other`) ?? ""
        assert.deepEqual(variables(text), variables(original), `${ns}:${key}`)
        assert.deepEqual(tags(text), tags(original), `${ns}:${key}`)
        assert.notEqual(text.trim(), "", `${ns}:${key} is empty`)
      }
    }
  })
}

test("resolves the system language by exact tag, then primary subtag", () => {
  assert.equal(resolveLanguage("en", ["fr"]), "en")
  assert.equal(resolveLanguage("system", ["en-GB"]), "en")
  assert.equal(resolveLanguage("system", ["xx-YY", "EN"]), "en")
  assert.equal(resolveLanguage("system", []), "en")
  assert.equal(resolveLanguage("system", ["xx"]), "en")
})
