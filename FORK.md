# Fork: Verzeichnis-Projekte und Projekt-Löschen

Dieser Fork von [anomalyco/opencode](https://github.com/anomalyco/opencode) ergänzt zwei Dinge und lässt sonst alles, wie es upstream ist:

1. **Projekt löschen:** Projekte lassen sich samt Sessions aus OpenCode entfernen (App, CLI, API).
2. **Verzeichnis-Modus (opt-in):** Jedes geöffnete Verzeichnis ist ein eigenes Projekt. Das Git-Repo darüber bleibt nur der VCS-Root.

Im Core bleibt der Standard der Modus `git`. Der gepackte Fork-Build startet dagegen im Modus `directory` (siehe „Einschalten“).

## Was geändert ist

Der Patch-Stack liegt auf `upstream/dev` und besteht aus drei Teilen. Die ersten beiden sind so geschnitten, dass sie upstream eingereicht werden können.

| Teil              | Commits                                                                                                                                                                                            | Für upstream gedacht |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Projekt löschen   | `feat(core): delete projects`, `feat(app): delete projects from Settings and Home`, `feat(cli): add project list and project remove`                                                               | ja                   |
| Verzeichnis-Modus | `feat(core): add an opt-in directory project mode`, `feat(core): keep directory projects apart …`, `feat(app): switch the project mode …`, `feat(cli): add project mode and project migrate`       | ja, als Opt-in       |
| Windows-Fix       | `fix(core): retry moving new git storage into place on Windows`                                                                                                                                    | ja, unabhängig       |
| Nur Fork          | `chore(desktop): run fork builds beside an installed OpenCode`, `feat(desktop): default fork builds to the directory project mode`, `script/fork/`, `.github/workflows/fork-sync.yml`, diese Datei | nein                 |

### Neue Dateien (die eigentliche Logik)

| Datei                                                                                 | Inhalt                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core/src/project/remove.ts`                                                 | Projekt löschen: Sessions, Permissions, Automations, Snapshot- und Shell-Ordner                                                                           |
| `packages/core/src/project/directory-mode.ts`                                         | Modus lesen und schreiben, Projekt-ID aus dem Pfad                                                                                                        |
| `packages/core/src/project/migrate.ts`                                                | Modus umschalten, Sessions umhängen, Snapshots mitnehmen                                                                                                  |
| `packages/app/src/settings/workspaces/project-delete*.ts(x)`                          | Löschdialog und seine Zustandsmaschine                                                                                                                    |
| `packages/app/src/settings/workspaces/project-mode.tsx`, `project-migrate-machine.ts` | Einstellung „Project mode“ und „Move sessions“                                                                                                            |
| `packages/cli/src/commands/handlers/project/*.ts`                                     | `opencode project list / remove / mode / migrate`                                                                                                         |
| `packages/desktop/src/main/lifecycle/fork.ts`                                         | Trennung vom installierten OpenCode (nur Fork)                                                                                                            |
| Tests                                                                                 | `packages/core/test/project-remove.test.ts`, `project-directory-mode.test.ts`, `packages/server/test/project.test.ts`, die `*-machine.test.ts` in der App |

### Eingriffe in bestehende Dateien (hier entstehen Rebase-Konflikte)

| Datei                                                      | Eingriff                                                                                                                                                                                       |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core/src/project.ts`                             | `resolveScoped` um `resolve` herum, eine Abfrage in `persist`, eine Abhängigkeit                                                                                                               |
| `packages/core/src/file-access.ts`                         | eine Bedingung: im Verzeichnis-Modus endet das Projekt am eigenen Ordner                                                                                                                       |
| `packages/core/src/worktree.ts`, `worktree/strategies.ts`  | Discovery für Verzeichnis-Projekte aus, Ordnername aus dem Hash-Teil der ID                                                                                                                    |
| `packages/core/src/git.ts`                                 | Retry beim Verschieben eines neuen Git-Speichers                                                                                                                                               |
| `packages/schema/src/project.ts`, `config/experimental.ts` | Event `project.removed`, `Project.Mode`, Config-Schlüssel `experimental.project_mode`                                                                                                          |
| `packages/protocol/src/groups/project.ts`                  | vier neue Endpunkte                                                                                                                                                                            |
| `packages/server/src/handlers/project.ts`, `routes.ts`     | Handler und Registrierung der neuen Dienste                                                                                                                                                    |
| `packages/client/src/solid/data.ts`                        | Event `project.removed`                                                                                                                                                                        |
| `packages/app/src/…`                                       | Menüeinträge in `project-options.tsx` und `home/projects/menu.tsx`, Durchreichen in vier Home-Dateien, `sync.tsx`, `shell.tsx`, `project.tsx`, `projects.tsx`, englische Texte in `i18n/en.ts` |
| `packages/cli/src/commands/commands.ts`, `index.ts`        | Befehlsdefinitionen                                                                                                                                                                            |
| `packages/desktop/src/main/lifecycle/configure.ts`         | ein Aufruf von `isolateFork()`                                                                                                                                                                 |

Generiert und nie von Hand zu ändern: `packages/client/src/*/generated/**`, `packages/client/src/effect/api/api.ts`, `packages/protocol/openapi.json`, `packages/core/src/plugin/skill/opencode/api*.md`.

## Verzeichnis-Modus

### Einschalten

- In der App: Einstellungen › Projekte › **Project mode** › **Folder**.
- Oder in der globalen Config: `{ "experimental": { "project_mode": "directory" } }`.
- Oder per Umgebungsvariable `OPENCODE_PROJECT_MODE=directory`. Sie gewinnt gegen die Config; die App zeigt die Einstellung dann gesperrt an.
- Oder per CLI: `opencode project mode directory`.

Der gepackte Fork-Build braucht das nicht: `packages/desktop/src/main/lifecycle/fork.ts` setzt `OPENCODE_PROJECT_MODE_DEFAULT=directory` für den Hintergrunddienst, den die App startet. Das ist nur die Vorgabe, solange weder Config noch `OPENCODE_PROJECT_MODE` einen Modus nennen; die Einstellung bleibt umschaltbar, und ein Wechsel steht danach in der Config. Ein von Hand gestartetes CLI (`opencode-cli serve`) erbt die Variable nicht und bleibt bei `git`.

Der Schlüssel heißt `experimental.project_mode` statt `project.mode`, weil die Repo-Regeln neue Schalter unter `experimental` verlangen. Er wird nur aus der globalen Config gelesen: Eine Projekt-Config kann nicht bestimmen, zu welchem Projekt sie gehört.

### Was der Modus bedeutet

|                                           | Modus `git`                               | Modus `directory`                                                                 |
| ----------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------- |
| Projekt                                   | das Repo (ID aus Remote oder Root-Commit) | das geöffnete Verzeichnis (ID `dir_` + Hash des normalisierten Pfads)             |
| `project.canonical`                       | Haupt-Checkout des Repos                  | das geöffnete Verzeichnis                                                         |
| `project.directory` (VCS-Root)            | Git-Worktree-Root                         | unverändert der Git-Worktree-Root                                                 |
| Parent, Child, Geschwister im selben Repo | ein Projekt                               | getrennte Projekte                                                                |
| Dateizugriff ohne Rückfrage               | ganzes Repo                               | nur das geöffnete Verzeichnis; der Rest des Repos läuft über `external_directory` |
| Diff-Ansicht, Snapshots, Undo             | auf das geöffnete Verzeichnis begrenzt    | genauso                                                                           |
| `AGENTS.md` vom Repo-Root                 | wird geladen                              | wird weiter geladen                                                               |
| Gespeicherte Permissions                  | pro Repo                                  | pro Verzeichnis                                                                   |

Pfade werden für die ID normalisiert: Unter Windows zählen Groß-/Kleinschreibung, `/` statt `\` und ein abschließender Trenner nicht; Laufwerke und UNC-Freigaben bleiben verschieden.

### Worktrees

- Ein Checkout, den OpenCode für ein Verzeichnis-Projekt anlegt („Neuer Arbeitsbereich“), gehört zu diesem Projekt.
- Das Haupt-Checkout und Worktrees, die außerhalb von OpenCode angelegt wurden, sind eigene Projekte, wenn man sie öffnet. Sie werden nicht automatisch als Arbeitsbereiche eines anderen Projekts gelistet.
- Bekannte Grenze: Für ein Unterverzeichnis-Projekt (etwa `repo/packages/app`) arbeitet eine Session im neuen Arbeitsbereich im Root des Checkouts, nicht in dessen `packages/app`.

### Moduswechsel und bestehende Sessions

- Der Wechsel ändert nur, wie Verzeichnisse **künftig** aufgelöst werden. Bestehende Sessions behalten ihr Projekt; nichts wird automatisch migriert.
- Der Wechsel wird abgelehnt, solange eine Session läuft.
- **Move sessions** (Einstellungen › Projekte) oder `opencode project migrate` hängt jede Session an das Projekt, das ihr Verzeichnis im aktuellen Modus hat. Das geht in beide Richtungen und beliebig oft.
- Die Migration kopiert die Snapshot-Objekte in den Speicher des neuen Projekts, damit Undo für ältere Schritte weiter funktioniert. Der alte Speicher bleibt liegen, bis das alte Projekt gelöscht wird.
- Nicht mitgenommen werden gespeicherte „Immer erlauben“-Regeln; sie hängen am Projekt.
- Sessions auf entfernten Workspaces werden nicht angefasst.
- Nach Wechsel und Migration lädt die App das Fenster neu.

## Projekt löschen

- App: Projektmenü auf der Startseite und in Einstellungen › Projekte › **Delete project…**. Der Dialog zeigt Pfad und Anzahl der Sessions.
- CLI: `opencode project list`, `opencode project remove <id|pfad>` (Alias `rm`).
- API: `DELETE /api/project/:projectID`, Event `project.removed`.
- Gelöscht werden die Sessions (mit Messages, Event-Streams, Jobs, Blobs), gespeicherte Permissions, Automations sowie `snapshot/<id>` und `shell/<id>` im Datenverzeichnis.
- Nicht angefasst werden Dateien im Projektordner und Worktree-Ordner.
- Abgelehnt wird das `global`-Projekt und ein Projekt mit laufender Session. Die App sperrt zusätzlich, wenn das Projekt in einem Tab des Fensters offen ist.
- „Aus Liste entfernen“ ohne Löschen heißt **Close** (Startseite und Einstellungen › Projekte).

## Mehrere Verzeichnisse pro Session (offen)

Nicht umgesetzt. Der vorhandene Mechanismus reicht dafür aus: Eine Session hat ein eigenes Permission-Regelwerk (`PATCH` der Session-Permissions), und eine Regel `{ "action": "external_directory", "resource": "<ordner>/*", "effect": "allow" }` gibt einen weiteren Ordner frei. Es fehlt die Oberfläche (Ordner hinzufügen, anzeigen, entfernen). Diffs und Undo decken Zusatzordner nicht ab, weil Snapshots am VCS-Root des Projekts hängen.

## Trennung vom installierten OpenCode

Ein gepackter Fork-Build läuft neben einem installierten OpenCode, ohne dessen Dienst oder Daten zu berühren:

|                              | installiertes OpenCode                                                                                   | Fork                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Profil, Daten, Config, Cache | `%APPDATA%\ai.opencode.desktop`, `%USERPROFILE%\.local\share\opencode`, `%USERPROFILE%\.config\opencode` | unter `%APPDATA%\opencode-fork`  |
| Datenbank                    | `opencode.db`                                                                                            | `opencode-local.db`              |
| Hintergrunddienst            | Port 28894, `service.json`                                                                               | Port 28895, `service-local.json` |

Eine Ausnahme: Das State-Verzeichnis `%USERPROFILE%\.local\state\opencode` teilen sich beide. Die Registrierungsdateien darin haben verschiedene Namen; Lock- und PTY-Dateien liegen im selben Ordner.

Das setzt voraus, dass das gebündelte CLI mit `OPENCODE_CHANNEL=local` gebaut ist; `script/fork/build.ps1` macht das.

Einstellungen übernehmen (liest das installierte OpenCode nur):

```powershell
.\script\fork\import-settings.ps1                  # Config und Desktop-Einstellungen
.\script\fork\import-settings.ps1 -Stop -WithData  # dazu Sessions, Projekte, Provider-Logins
```

Vorhandenes im Fork wird nur mit `-Force` überschrieben. Die Datenbank wird per `VACUUM INTO` kopiert, weil eine Dateikopie den WAL-Teil verlieren würde.

Nur die Provider-Logins übernehmen, ohne die Fork-Datenbank zu ersetzen (beide Apps müssen laufen):

```powershell
bun script/fork/import-credentials.ts          # zeigt, was kopiert würde
bun script/fork/import-credentials.ts --write  # kopiert
```

Das Skript kopiert nur Logins für Anbieter, für die der Fork noch keinen hat, und gibt nie einen Schlüssel aus. Die Anbieter selbst (Name, URL, Modelle) stehen in `opencode.json` und kommen mit `import-settings.ps1`.

## Lokal bauen und installieren (Windows)

Voraussetzungen: Git und Bun in der Version aus `packageManager` in `package.json` oder neuer. Rust, Visual Studio Build Tools und Python werden nicht gebraucht.

```powershell
bun install
.\script\fork\build.ps1              # dist\desktop\app\OpenCode Dev.exe
.\script\fork\build.ps1 -Installer   # zusätzlich dist\desktop\opencode-desktop-win-x64.exe
```

- Der Build ist nicht signiert; SmartScreen fragt beim Installer nach.
- Der Fork-Build meldet sich beim Start als Handler für `opencode://`-Links an. Das installierte OpenCode holt sich das bei seinem nächsten Start zurück.

## Auto-Updater

Gewählt: **im Fork-Build deaktiviert.** Der Updater ist upstream in jedem gepackten Build aktiv, prüft keine Signatur und erlaubt Downgrades; er würde den Fork durch einen offiziellen Build ersetzen. Er schaltet sich nur ab, wenn `resources\app-update.yml` fehlt. `script/fork/build.ps1` löscht die Datei nach dem Packen, die App zeigt dann „Updates unavailable“.

Updates kommen deshalb als neuer Installer aus den Releases des Forks und werden von Hand installiert. Den Updater auf die Fork-Releases umzubiegen ist möglich (Feed `https://github.com/<fork>/releases/latest/download/` plus `latest.yml`), aber nicht umgesetzt und nicht getestet.

## Sync mit upstream

`.github/workflows/fork-sync.yml` läuft täglich und auf Knopfdruck:

1. Job `check` (Linux): holt `upstream/dev` und die Release-Tags und nimmt als Ziel den Commit, aus dem das neueste Upstream-Release geschnitten wurde (oder den per Eingabe `ref` genannten).
2. Rebased den Patch-Stack darauf und prüft die Typen mit `bun run typecheck:tsc`, wie upstreams eigene CI.
3. Job `build` (Windows): wiederholt den Rebase, lässt die Tests der Patches laufen, baut CLI, App und Installer und legt ein Release `fork-vX.Y.Z` mit Installer und CLI an.
4. Job `report`: legt ein Issue im Fork an, wenn einer der beiden Jobs scheitert.

Der Workflow löst nie selbst einen Konflikt und veröffentlicht nichts, wenn ein Schritt scheitert.

Der Typecheck läuft bewusst nicht auf dem Windows-Runner: Im ersten Lauf (2026-12-02) ließ sich dort nach `bun run typecheck` kein Prozess mehr starten (Exit-Code `-1073741502`, also `0xC0000142`), auch nicht für das Issue. Die Ursache ist nicht geklärt.

Einmalig im Fork einzurichten:

- Der Patch-Branch muss der **Default-Branch** des Forks sein, sonst laufen geplante Workflows nicht.
- **Issues** im Fork einschalten (bei Forks standardmäßig aus).
- Upstreams eigene Workflows im Fork deaktivieren; sie erwarten Runner und Zugänge, die der Fork nicht hat.
- Optional ein Secret `FORK_SYNC_TOKEN` (Token mit `repo` und `workflow`): Nur damit kann der Workflow den rebasten Branch zurückschreiben, weil upstream regelmäßig Workflow-Dateien ändert. Ohne das Secret baut und veröffentlicht er trotzdem, der Branch im Fork bleibt aber auf dem alten Stand.

Der Fork liegt unter [jlnzll/opencode](https://github.com/jlnzll/opencode). Bis zu einem Release ist der Workflow noch nicht durchgelaufen.

### Von Hand rebasen

```powershell
git fetch upstream
git switch feat/directory-projects
git rebase upstream/dev
```

Bei Konflikten:

- **Generierte Dateien** (siehe oben) nie von Hand mergen. Upstreams Version nehmen (`git checkout --ours <datei>` während des Rebase), den Rebase-Schritt abschließen und danach neu generieren: `bun run generate` in `packages/protocol`, dann in `packages/client`.
- **`packages/core/src/project.ts`:** Upstreams `resolve` und `persist` übernehmen und die drei Eingriffe wieder einsetzen: `mode = yield* DirectoryMode.Service`, die Bedingung `DirectoryMode.owns(project.id)` in `persist`, und `resolveScoped` samt `resolve: resolveScoped` im `Service.of`.
- **`packages/app/src/runtime/i18n/en.ts`:** Die Fork-Schlüssel (`project.delete.*`, `settings.projects.mode.*`, `settings.projects.migrate.*`) hinter upstreams Stand wieder anhängen.
- **Menüs der App:** Die Einträge sind je ein `<Menu.Item>`; nach upstreams Umbauten an der passenden Stelle wieder einfügen.

Danach prüfen:

```powershell
bun run typecheck
cd packages\core;   bun run script/test.ts test/project-directory-mode.test.ts test/project-remove.test.ts test/project.test.ts test/worktree.test.ts
cd ..\server;       bun run ../core/script/test.ts test/project.test.ts
cd ..\client;       bun run test
cd ..\app;          bun test --conditions=browser --isolate --preload ../ui/test/solid-jsx.ts --preload ./happydom.ts ./src/settings/workspaces
```

Tests in `packages/server` und `packages/cli` nie mit blankem `bun test` starten: Nur der Weg über `core/script/test.ts` leitet Home- und Datenverzeichnis um.

## Zurück zum offiziellen OpenCode

Der Fork ersetzt das offizielle OpenCode nicht, es ist also nichts zurückzustellen:

1. Fork beenden (auch den Hintergrunddienst: `.\script\fork\import-settings.ps1 -Stop` beendet beide).
2. Fork deinstallieren oder `dist\desktop\app` löschen.
3. `%APPDATA%\opencode-fork` löschen, wenn die Fork-Daten nicht mehr gebraucht werden.
4. Das offizielle OpenCode einmal starten, damit `opencode://`-Links wieder dorthin zeigen.

Sessions aus dem Fork ins offizielle OpenCode zu übernehmen ist nicht vorgesehen. Im Verzeichnis-Modus angelegte Projekte (`dir_…`) kennt das offizielle OpenCode als normale Projektzeilen, löst ihre Verzeichnisse aber wieder nach Git auf.

## Manueller Testplan (Desktop-App)

Vorbereitung: ein Git-Repo mit Unterordnern (`repo`, `repo\packages\app`, `repo\packages\web`) und ein Ordner ohne Git.

**Start und Trennung**

- [ ] Fork starten, während das installierte OpenCode läuft. Beide bleiben benutzbar.
- [ ] Im Log unter `%APPDATA%\opencode-fork\desktop\logs` steht `auto updater disabled`; die App bietet kein Update an.

**Projekt löschen (Modus egal)**

- [ ] Zwei Ordner öffnen, je eine Session anlegen.
- [ ] Startseite › Projektmenü › Delete project…: Dialog zeigt Pfad und Session-Anzahl; nach dem Löschen verschwindet das Projekt ohne Neustart, der Ordner auf der Platte bleibt.
- [ ] Dasselbe über Einstellungen › Projekte.
- [ ] Projekt löschen, während ein Tab davon offen ist: „Delete project“ ist gesperrt.
- [ ] Projektmenü › Close blendet das Projekt aus; „Projekt hinzufügen“ bringt es mit seinen Sessions zurück.

**Verzeichnis-Modus**

- [ ] Einstellungen › Projekte › Project mode › Folder. Das Fenster lädt neu.
- [ ] `repo`, `repo\packages\app` und `repo\packages\web` nacheinander öffnen: drei Projekte in der Liste, kein Sprung auf `repo`.
- [ ] In `app` und `web` je eine Session anlegen: Jede erscheint nur unter ihrem Projekt.
- [ ] Neue Session in `app`: Unter dem Eingabefeld stehen Projekt `app`, der Branch und der Pfad des Unterordners.
- [ ] Den Agenten eine Datei in `app` ändern lassen: Diff-Ansicht zeigt die Änderung; Undo nimmt sie zurück.
- [ ] Den Agenten eine Datei in `repo\packages\web` lesen lassen: Es kommt eine Rückfrage für ein externes Verzeichnis.
- [ ] Den Ordner ohne Git öffnen: eigenes Projekt, Session möglich.
- [ ] Neuer Arbeitsbereich für ein Projekt: Die Session darin erscheint unter demselben Projekt.

**Moduswechsel**

- [ ] Zurück auf Repository: bestehende Sessions bleiben, wo sie sind.
- [ ] Move sessions: Die Sessions aus `app` und `web` liegen danach unter `repo`. Undo eines älteren Schritts funktioniert weiter.
- [ ] Wieder auf Folder und Move sessions: Die Sessions liegen wieder unter `app` und `web`.
- [ ] Moduswechsel bei laufender Session wird mit Fehlermeldung abgelehnt.

**Update-Pfad**

- [ ] Neuen Installer aus den Fork-Releases über die bestehende Installation installieren: Projekte, Sessions und Einstellungen sind danach noch da.
