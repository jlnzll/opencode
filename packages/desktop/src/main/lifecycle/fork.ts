import path from "node:path"
import { app } from "electron"

// FORK: a packaged build of this fork runs beside an installed OpenCode instead of replacing it. It keeps its
// own profile, data and config under one folder, and finds its background service through the `local` channel's
// registration and port (the bundled CLI is built with OPENCODE_CHANNEL=local). Without this, the app would adopt
// the installed service's registration, stop that service for its version, and open the installed database.
// The background service it starts inherits the default project mode; Settings can still change it.
export function isolateFork() {
  if (!app.isPackaged) return
  process.env.OPENCODE_DESKTOP_SERVER_CHANNEL ??= "local"
  process.env.OPENCODE_DESKTOP_TEST_ROOT ??= path.join(app.getPath("appData"), "opencode-fork")
  process.env.OPENCODE_PROJECT_MODE_DEFAULT ??= "directory"
}
