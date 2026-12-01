// FORK: copies a SQLite database that may be open in another process. A file copy would miss the WAL.
import { Database } from "bun:sqlite"

const [source, target] = process.argv.slice(2)
if (!source || !target) throw new Error("usage: bun copy-database.ts <source> <target>")
if (await Bun.file(target).exists()) throw new Error(`Target exists: ${target}`)

const db = new Database(source, { readonly: true })
db.query("VACUUM INTO ?").run(target)
db.close()
