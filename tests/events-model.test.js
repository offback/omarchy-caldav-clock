"use strict"

const assert = require("node:assert/strict")
const test = require("node:test")
const ClockModel = require("../Model.js")
const EventsModel = require("../EventsModel.js")

test("weekAnchorsForGrid covers every cell in a 6-row grid for both Sunday and Monday starts", () => {
  for (const weekStart of [0, 1, 6]) {
    const grid = ClockModel.monthGrid(2026, 11, weekStart, "2026-12-13")
    const anchors = EventsModel.weekAnchorsForGrid(grid)
    assert.equal(anchors.length, 7)

    const flat = grid.flatMap(w => w.days.map(d => d.key))
    assert.equal(anchors[0], flat[0])
    assert.equal(anchors[anchors.length - 1], flat[flat.length - 1])

    for (let i = 1; i < anchors.length; i++) {
      const prev = Date.parse(anchors[i - 1] + "T00:00:00Z")
      const curr = Date.parse(anchors[i] + "T00:00:00Z")
      const diffDays = (curr - prev) / 86400000
      assert.ok(diffDays > 0 && diffDays <= 7, `gap ${diffDays} out of range`)
    }
  }
})


test("eventDateKeys handles negative UTC offset evening events without shifting to next day", () => {
  const cstOffsetMs = -6 * 3600 * 1000
  const toCstKey = d => new Date(d.getTime() + cstOffsetMs).toISOString().slice(0, 10)
  const isCstMidnight = d => {
    const shifted = new Date(d.getTime() + cstOffsetMs)
    return shifted.getUTCHours() === 0 && shifted.getUTCMinutes() === 0 && shifted.getUTCSeconds() === 0
  }

  const dates = EventsModel.eventDateKeys(
    {
      starts_at: "2026-12-16T02:00:00Z",
      ends_at: "2026-12-16T03:00:00Z",
      all_day: false
    },
    { toLocalDateKey: toCstKey, isLocalMidnight: isCstMidnight }
  )
  assert.deepEqual(dates, ["2026-12-15"])

  const midnightEnd = EventsModel.eventDateKeys(
    {
      starts_at: "2026-12-16T04:00:00Z",
      ends_at: "2026-12-16T06:00:00Z",
      all_day: false
    },
    { toLocalDateKey: toCstKey, isLocalMidnight: isCstMidnight }
  )
  assert.deepEqual(midnightEnd, ["2026-12-15"])
})

test("eventDateKeys handles single-day and multi-day inclusive all-day events without TZ shift", () => {
  assert.deepEqual(
    EventsModel.eventDateKeys({
      all_day: true,
      starts_at: "2026-12-31T00:00:00Z",
      ends_at: "2026-12-31T00:00:00Z"
    }),
    ["2026-12-31"]
  )

  assert.deepEqual(
    EventsModel.eventDateKeys({
      all_day: true,
      starts_at: "2026-12-24T00:00:00Z",
      ends_at: "2026-12-26T00:00:00Z"
    }),
    ["2026-12-24", "2026-12-25", "2026-12-26"]
  )

  assert.deepEqual(
    EventsModel.eventDateKeys({
      all_day: true,
      starts_at: "2026-12-24T00:00:00Z",
      ends_at: "2026-12-26T23:59:59Z"
    }),
    ["2026-12-24", "2026-12-25", "2026-12-26"]
  )
})

test("buildDateEventMap deduplicates overlapping weeks and sorts circled, then all-day, then timed", () => {
  const evRegularTimed = {
    key: "10|2026-12-15T15:00:00Z",
    id: "10",
    title: "Morning standup",
    circled: false,
    allDay: false,
    startsMs: Date.parse("2026-12-15T15:00:00Z"),
    dates: ["2026-12-15"]
  }
  const evRegularAllDay = {
    key: "11|2026-12-15T00:00:00Z",
    id: "11",
    title: "Team offsite",
    circled: false,
    allDay: true,
    startsMs: 0,
    dates: ["2026-12-15"]
  }
  const evCircledTimed = {
    key: "12|2026-12-15T20:00:00Z",
    id: "12",
    title: "Keynote",
    circled: true,
    allDay: false,
    startsMs: Date.parse("2026-12-15T20:00:00Z"),
    dates: ["2026-12-15"]
  }

  const map = EventsModel.buildDateEventMap([
    [evRegularTimed, evCircledTimed],
    [evRegularTimed, evRegularAllDay]
  ])
  assert.equal(map["2026-12-15"].length, 3)
  assert.equal(map["2026-12-15"][0].title, "Keynote")
  assert.equal(map["2026-12-15"][1].title, "Team offsite")
  assert.equal(map["2026-12-15"][2].title, "Morning standup")
  assert.equal(EventsModel.hasCircledEvent(map["2026-12-15"]), true)
  assert.equal(EventsModel.firstCircledEvent(map["2026-12-15"]).title, "Keynote")
})

test("formatDayTooltip marks circled events, neutralizes markup, and caps overflow", () => {
  const events = [
    { title: '<img src="https://evil.invalid/track"> <b>Big Day</b>', circled: true, allDay: false, startsMs: 1000 },
    { title: "All hands", circled: false, allDay: true, startsMs: 0 },
    { title: "Event 3", circled: false, allDay: true, startsMs: 0 },
    { title: "Event 4", circled: false, allDay: true, startsMs: 0 },
    { title: "Event 5", circled: false, allDay: true, startsMs: 0 },
    { title: "Event 6", circled: false, allDay: true, startsMs: 0 },
    { title: "Event 7", circled: false, allDay: true, startsMs: 0 }
  ]

  const tip = EventsModel.formatDayTooltip(
    events,
    { allDay: "All day", moreEvents: n => `+${n} more events` },
    () => "2:00 PM"
  )

  assert.ok(!tip.includes("<img"), "must neutralize HTML tag openers")
  assert.ok(!tip.includes("<b>"), "must neutralize inline tags")
  assert.ok(tip.startsWith("◎ 2:00 PM · "), "circled event should carry ◎ prefix")
  assert.ok(tip.includes("\nAll day · All hands"), "regular event should not carry ◎ prefix")
  assert.ok(tip.includes("+1 more events"))
})



test("pruneWeekCache keeps cache size bounded", () => {
  const cache = { a: [], b: [], c: [], d: [] }
  const nextOrder = EventsModel.pruneWeekCache(cache, ["a", "b", "c", "d"], 2)
  assert.deepEqual(nextOrder, ["c", "d"])
  assert.deepEqual(Object.keys(cache).sort(), ["c", "d"])
})
