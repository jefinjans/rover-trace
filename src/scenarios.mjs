import { replay, yawBaseline } from "./replay.mjs";

export const scenarios = {
  nominal: "Clean drive and turns",
  slip: "One wheel spins on loose ground",
  stall: "One wheel is obstructed",
  encoder: "Encoder output freezes",
  incomplete: "Encoder data goes missing",
  ambiguous: "Gyro bias during a turn",
  no_current: "Wheel obstruction without current data",
  symmetric: "Both wheels slip equally",
  gap: "Telemetry logger pauses"
};

export function simulate(kind, seed = 7) {
  if (!Object.hasOwn(scenarios, kind)) throw new Error("Unknown scenario: " + kind);
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error("Seed must be an unsigned 32-bit integer.");
  let state = seed;
  const random = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const side = seed % 2 ? "left" : "right";
  const direction = seed % 3 ? 1 : -1;
  const track = 0.29 + 0.06 * random();
  const start = (100 + Math.floor(random() * 35)) / 50;
  const end = start + (32 + Math.floor(random() * 28)) / 50;
  const speed = 0.47 + 0.14 * random();
  const severity = random();
  const rows = [];

  for (let i = 0; i <= 325; i++) {
    const time = i / 50;
    const inFault = time >= start && time < end;
    if (inFault && kind === "gap") continue;
    const ramp = Math.min(1, time / 0.85, (6.5 - time) / 0.85);
    const turn = 0.115 * Math.sin(2.2 * time);
    const command = { left: direction * (speed * ramp - turn * ramp), right: direction * (speed * ramp + turn * ramp) };
    const rim = { ...command };
    const ground = { ...command };
    const measured = {};
    const current = { left: 0.60 + 0.08 * random(), right: 0.60 + 0.08 * random() };
    let gyroBias = 0.024;
    if (inFault) {
      if (kind === "slip") {
        rim[side] += direction * (0.10 + 0.10 * severity);
        ground[side] *= 0.36 + 0.20 * severity;
        current[side] = 0.19 + 0.07 * random();
      } else if (kind === "stall" || kind === "no_current") {
        rim[side] = ground[side] = 0;
        current[side] = kind === "stall" ? 1.4 + 0.35 * random() : null;
      } else if (kind === "encoder") {
        measured[side] = 0;
      } else if (kind === "incomplete") {
        measured[side] = null;
      } else if (kind === "ambiguous") {
        gyroBias += 0.55 + 0.45 * severity;
      } else if (kind === "symmetric") {
        const loss = 0.19 + 0.05 * severity;
        ground.left -= direction * loss;
        ground.right -= direction * loss;
        current.left = current.right = 0.24;
      }
    }
    for (const wheel of ["left", "right"]) {
      if (!Object.hasOwn(measured, wheel)) {
        const noise = 0.014 * (random() - 0.5);
        measured[wheel] = Math.round((rim[wheel] + noise) / 0.008) * 0.008;
      }
    }
    rows.push({
      time_s: time,
      command_left_mps: command.left,
      command_right_mps: command.right,
      wheel_left_mps: measured.left,
      wheel_right_mps: measured.right,
      gyro_rad_s: (ground.right - ground.left) / track + gyroBias + 0.048 * (random() - 0.5),
      current_left_a: current.left,
      current_right_a: current.right
    });
  }
  const truth = kind === "nominal" ? null : {
    kind: kind === "no_current" ? "ambiguous" : kind,
    side: ["stall", "slip", "encoder"].includes(kind) ? side : null,
    start_s: start, end_s: end
  };
  return { rows, truth, settings: { track } };
}

export function benchmark(runs = 24) {
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 1000) throw new Error("Runs must be an integer from 1 to 1000.");
  const report = [];
  for (const kind of Object.keys(scenarios)) {
    const row = { scenario: kind, runs, yaw_hits: 0, replay_hits: 0, correct_class: 0,
      correct_without_current: 0, extra_events: 0, mean_delay_ms: null };
    const delays = [];
    for (let seed = 101; seed < 101 + runs; seed++) {
      const { rows, truth, settings } = simulate(kind, seed);
      const result = replay(rows, settings);
      const masked = replay(withoutCurrent(rows), settings);
      const overlaps = (event) => truth && event.start_s < truth.end_s && event.end_s >= truth.start_s;
      const baseline = yawBaseline(rows, settings);
      const events = [...result.events, ...result.gaps.map((gap) => ({
        kind: "gap", side: null, start_s: gap.after_s, end_s: gap.before_s, detected_s: gap.before_s
      }))];
      if (kind === "nominal") {
        row.yaw_hits += Number(baseline.length > 0);
        row.replay_hits += Number(events.length > 0);
      } else {
        row.yaw_hits += Number(baseline.some(overlaps));
        row.replay_hits += Number(events.some(overlaps));
        const exact = events.find((event) => overlaps(event) && event.kind === truth.kind && event.side === truth.side);
        if (exact) {
          row.correct_class++;
          if (kind !== "gap") delays.push(1000 * (exact.detected_s - truth.start_s));
        }
        if (kind === "gap" ? masked.gaps.length :
          masked.events.some((event) => overlaps(event) && event.kind === truth.kind && event.side === truth.side)) {
          row.correct_without_current++;
        }
      }
      row.extra_events += events.filter((event) => !overlaps(event)).length;
    }
    if (delays.length) row.mean_delay_ms = Math.round(delays.reduce((sum, value) => sum + value, 0) / delays.length);
    report.push(row);
  }
  return report;
}

export function withoutCurrent(rows) {
  return rows.map((row) => ({ ...row, current_left_a: null, current_right_a: null }));
}
