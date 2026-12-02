import { describe, expect, test } from "bun:test"
import {
  createProjectMigrateState,
  isProjectMigrateBusy,
  isProjectMigrateRunning,
  transitionProjectMigrate,
  type ProjectMigrateEffect,
  type ProjectMigrateEvent,
  type ProjectMigrateState,
} from "./project-migrate-machine"

type Replayed = { state: ProjectMigrateState; effects: ProjectMigrateEffect[] }

function replay(events: ProjectMigrateEvent[], state: ProjectMigrateState = createProjectMigrateState()) {
  const initial: Replayed = { state, effects: [] }

  return events.reduce((current, event) => {
    const next = transitionProjectMigrate(current.state, event)

    return { state: next.state, effects: [...current.effects, ...next.effects] }
  }, initial)
}

// Attempts: the confirmation is 1 and the run 2.
const running = replay([{ type: "requested" }, { type: "confirm.accepted", attempt: 1 }]).state

describe("project migrate", () => {
  test("moves nothing until the confirmation is accepted", () => {
    const asked = replay([{ type: "requested" }])

    expect(asked.effects).toEqual([{ type: "open.confirm", attempt: 1 }])
    expect(isProjectMigrateRunning(asked.state)).toBe(false)

    const cancelled = replay([{ type: "confirm.cancelled", attempt: 1 }], asked.state)

    expect(cancelled.effects).toEqual([])
    expect(isProjectMigrateBusy(cancelled.state)).toBe(false)

    const accepted = replay([{ type: "confirm.accepted", attempt: 1 }], asked.state)

    expect(accepted.effects).toMatchObject([{ type: "run", attempt: 2 }])
    expect(isProjectMigrateRunning(accepted.state)).toBe(true)
  })

  test("runs once however often it is asked, and survives its dialog closing", () => {
    const again = replay([{ type: "requested" }, { type: "confirm.cancelled", attempt: 1 }], running)

    expect(again.state).toBe(running)
    expect(again.effects).toEqual([])
  })

  test.each([
    ["success reloads what the client has loaded", [{ type: "succeeded", attempt: 2 }], ["timer.stop", "reload"]],
    [
      "a running session is reported",
      [{ type: "failed", attempt: 2, failure: { kind: "busy" } }],
      ["timer.stop", "toast.failed"],
    ],
    [
      "a run that timed out and succeeded later still reloads",
      [
        { type: "timed-out", attempt: 2 },
        { type: "succeeded", attempt: 2 },
      ],
      ["timer.stop", "toast.failed", "reload"],
    ],
    [
      "a run that finishes after its owner is gone still reloads",
      [{ type: "disposed" }, { type: "succeeded", attempt: 2 }],
      ["timer.stop", "reload"],
    ],
    ["a stale failure changes nothing", [{ type: "failed", attempt: 1, failure: { kind: "busy" } }], []],
  ] satisfies [string, ProjectMigrateEvent[], ProjectMigrateEffect["type"][]][])("%s", (_, events, effects) => {
    const result = replay(events, running)

    expect(result.effects.map((effect) => effect.type)).toEqual(effects)
    expect(isProjectMigrateRunning(result.state)).toBe(effects.length === 0)
  })
})
