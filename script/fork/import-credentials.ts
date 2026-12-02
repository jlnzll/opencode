// Copies provider logins from the installed OpenCode's service into the fork's, through the same API
// `opencode auth export | opencode auth import` uses. Both services must be running.
// Only integrations the fork has no login for are copied, and no secret is ever printed.
//
//   bun script/fork/import-credentials.ts            show what would be copied
//   bun script/fork/import-credentials.ts --write    copy

import os from "node:os"
import path from "node:path"

type Registration = { url: string; password?: string }
type Entry = { id: string; integrationID: string; label: string; value: unknown; active?: boolean }

const state = path.join(process.env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state"), "opencode")
const write = process.argv.includes("--write")

const installed = await connect("service.json")
const fork = await connect("service-local.json")
const source = await list(installed)
const target = await list(fork)
const present = new Set(target.map((entry) => entry.integrationID))
const missing = source.filter((entry) => !present.has(entry.integrationID))

console.log("installed:", summary(source))
console.log("fork:     ", summary(target))
if (missing.length === 0) console.log("Nothing to copy.")

for (const entry of missing) {
  if (!write) {
    console.log(`would copy ${entry.integrationID} (${entry.active ? "active" : "inactive"})`)
    continue
  }
  const response = await fetch(new URL("/api/credential", fork.url), {
    method: "POST",
    headers: { ...headers(fork), "content-type": "application/json" },
    body: JSON.stringify({
      id: entry.id,
      integrationID: entry.integrationID,
      label: entry.label,
      value: entry.value,
      activate: entry.active === true,
    }),
  })
  // The response repeats the stored secret, so only its status is reported.
  console.log(`${entry.integrationID}: ${response.ok ? "copied" : `failed with HTTP ${response.status}`}`)
  if (!response.ok) process.exitCode = 1
}
if (!write && missing.length > 0) console.log("Run again with --write to copy.")

async function connect(name: string) {
  const file = Bun.file(path.join(state, name))
  if (!(await file.exists())) throw new Error(`${name} not found in ${state}: start that OpenCode first`)
  return (await file.json()) as Registration
}

function headers(service: Registration) {
  if (!service.password) return {}
  return { authorization: `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}` }
}

async function list(service: Registration) {
  const response = await fetch(new URL("/api/credential", service.url), { headers: headers(service) })
  if (!response.ok) throw new Error(`${service.url} answered HTTP ${response.status}`)
  return ((await response.json()) as { data: Entry[] }).data
}

function summary(entries: Entry[]) {
  const counts = Map.groupBy(entries, (entry) => entry.integrationID)
  return [...counts].map(([id, group]) => `${id} x${group.length}`).join(", ") || "none"
}
