import assert from "node:assert/strict";
import test from "node:test";
import { columns, parseCsv, replay, toCsv, yawBaseline } from "../src/replay.mjs";
import { simulate, withoutCurrent } from "../src/scenarios.mjs";

test("numeric CSV preserves times, values and missing observations", () => {
  const { rows } = simulate("incomplete");
  assert.deepEqual(parseCsv("\uFEFF" + toCsv(rows).replaceAll("\n", "\r\n")), rows);
  assert.throws(() => parseCsv(columns.join(",") + "\n1,0,0,0,0,0,0,0\n1,0,0,0,0,0,0,0"), /strictly increasing/);
  assert.throws(() => parseCsv(columns.join(",") + "\n0,no,0,0,0,0,0,0"), /Invalid command_left_mps/);
  assert.throws(() => parseCsv("time_s,wheel_left_mps\n0,0\n1,1"), /telemetry column/);
});

test("diagnoses observable faults under mirrored and reverse motion", () => {
  for (const kind of ["slip", "stall", "encoder", "incomplete", "ambiguous", "no_current"]) {
    for (const seed of [3, 4, 5, 6]) {
      const { rows, truth, settings } = simulate(kind, seed);
      const { events } = replay(rows, settings);
      assert.equal(events.length, 1, kind + " seed " + seed);
      assert.equal(events[0].kind, truth.kind);
      assert.equal(events[0].side, truth.side);
      assert.ok(Math.abs(events[0].detected_s - truth.start_s - 0.18) < 1e-9);
    }
  }
});

test("current ablation makes localized diagnoses unresolved", () => {
  for (const kind of ["slip", "stall", "encoder"]) {
    const { rows, settings } = simulate(kind);
    const result = replay(withoutCurrent(rows), settings);
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0].kind, "ambiguous");
    assert.equal(result.events[0].side, null);
    assert.ok(result.events[0].reasons.includes("Per-wheel current evidence is incomplete"));
  }
});

test("turns and symmetric slip produce no diagnostic claims", () => {
  for (const kind of ["nominal", "symmetric"]) {
    const { rows, settings } = simulate(kind);
    assert.deepEqual(replay(rows, settings).events, []);
    assert.deepEqual(yawBaseline(rows, settings), []);
  }
});

test("stall evades the yaw-only baseline, while one-sided slip exceeds it", () => {
  for (const kind of ["stall", "slip"]) {
    const { rows, settings } = simulate(kind);
    assert.equal(yawBaseline(rows, settings).length, kind === "slip" ? 1 : 0);
    assert.equal(replay(rows, settings).events.length, 1);
  }
});

test("short spikes and widely separated evidence do not qualify for an event", () => {
  const { rows, settings } = simulate("nominal");
  for (const row of rows.slice(60, 65)) row.gyro_rad_s += 2;
  for (const row of rows.slice(90, 100)) row.gyro_rad_s += 2;
  const gapped = [...rows.slice(0, 94), ...rows.slice(98)];
  // Exclude enough rows for the remaining fault samples to straddle a timeout.
  gapped.find((row) => row.time_s === 1.96).time_s += 0.2;
  for (const row of gapped.slice(95)) row.time_s += 0.2;
  const { events, gaps } = replay(gapped, settings);
  assert.equal(events.length, 0);
  assert.equal(gaps.length, 1);
});
