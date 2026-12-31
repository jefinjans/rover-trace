export const columns = [
  "time_s", "command_left_mps", "command_right_mps",
  "wheel_left_mps", "wheel_right_mps", "gyro_rad_s",
  "current_left_a", "current_right_a"
];

export const labels = {
  nominal: "No anomaly detected",
  slip: "Likely wheel slip",
  stall: "Likely stall or obstruction",
  encoder: "Likely encoder freeze",
  incomplete: "Missing telemetry",
  ambiguous: "Unresolved sensor disagreement"
};

export const defaults = {
  track: 0.32,
  yawThreshold: 0.45,
  engageSeconds: 0.18,
  releaseSeconds: 0.22,
  maxGap: 0.20
};

export function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  const header = lines.shift().split(",").map((cell) => cell.trim());
  if (new Set(header).size !== header.length || columns.some((key) => !header.includes(key))) {
    throw new Error("CSV needs each RoverTrace telemetry column exactly once. See the README for the schema.");
  }
  const indices = columns.map((key) => header.indexOf(key));
  let previous = -Infinity;
  const rows = [];
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const cells = line.split(",");
    const lineNumber = index + 2;
    if (cells.length !== header.length) throw new Error("Wrong column count on line " + lineNumber);
    const row = Object.fromEntries(columns.map((key, index) => {
      const raw = cells[indices[index]].trim();
      const value = raw === "" ? null : Number(raw);
      if (value !== null && !Number.isFinite(value)) throw new Error("Invalid " + key + " on line " + lineNumber);
      return [key, value];
    }));
    if (row.time_s === null || row.time_s < 0 || row.time_s <= previous) {
      throw new Error("Timestamps must be nonnegative and strictly increasing. See line " + lineNumber);
    }
    previous = row.time_s;
    rows.push(row);
  }
  if (rows.length < 2) throw new Error("Provide at least two telemetry rows.");
  return rows;
}

export function toCsv(rows) {
  return columns.join(",") + "\n" + rows.map((row) =>
    columns.map((key) => row[key] ?? "").join(",")
  ).join("\n") + "\n";
}

function inspect(row, config) {
  const missing = columns.slice(1, 6).filter((key) => row[key] == null);
  if (missing.length) {
    return { kind: "incomplete", side: null, yaw: null, residual: null, reasons: missing.map((key) => "Missing " + key) };
  }

  const yaw = (row.wheel_right_mps - row.wheel_left_mps) / config.track;
  const residual = yaw - row.gyro_rad_s;
  const cases = [
    ["left", row.wheel_right_mps - config.track * row.gyro_rad_s],
    ["right", row.wheel_left_mps + config.track * row.gyro_rad_s]
  ];
  const matches = [];
  const add = (kind, side, ...reasons) => matches.push({ kind, side, reasons });
  for (const [side, inferred] of cases) {
    const command = row["command_" + side + "_mps"];
    const wheel = row["wheel_" + side + "_mps"] * Math.sign(command);
    const ground = inferred * Math.sign(command);
    const current = row["current_" + side + "_a"];
    const moving = Math.abs(command) >= 0.25;
    const nearZero = Math.abs(wheel) <= 0.07;
    const disagreement = Math.abs(residual) >= config.yawThreshold;
    if (moving && nearZero && !disagreement && current !== null && current >= 1.25) {
      add("stall", side, "Wheel speed near zero under command", "High motor current", "Gyro agrees with encoder yaw");
    }
    if (moving && nearZero && disagreement && ground >= 0.20 && current !== null && current >= 0.35 && current <= 0.95) {
      add("encoder", side, "Encoder reports near zero under command", "Gyro implies continued wheel motion", "Motor current is in the nominal band");
    }
    if (moving && disagreement && wheel > Math.abs(command) + 0.08 &&
        wheel - ground >= 0.16 && current !== null && current <= 0.32) {
      add("slip", side, "Wheel is spinning faster than commanded", "Gyro implies less ground speed", "Motor current indicates light loading");
    }
  }

  if (matches.length === 1) return { ...matches[0], yaw, residual };
  const lowWheel = cases.some(([side]) =>
    Math.abs(row["command_" + side + "_mps"]) >= 0.25 && Math.abs(row["wheel_" + side + "_mps"]) <= 0.07);
  if (Math.abs(residual) >= config.yawThreshold || lowWheel || matches.length > 1) {
    const reasons = [];
    if (Math.abs(residual) >= config.yawThreshold) reasons.push("Encoder yaw disagrees with gyro");
    if (lowWheel) reasons.push("Commanded motion with near-zero wheel feedback");
    if (row.current_left_a == null || row.current_right_a == null) reasons.push("Per-wheel current evidence is incomplete");
    reasons.push("Signals do not support a single cause");
    return { kind: "ambiguous", side: null, yaw, residual, reasons };
  }
  return { kind: "nominal", side: null, yaw, residual, reasons: [] };
}

export function replay(rows, settings = {}) {
  const config = { ...defaults, ...settings };
  for (const [name, value] of Object.entries(config)) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(name + " must be a finite positive number.");
  }
  const events = [];
  const gaps = [];
  const trace = [];
  let candidate = null;
  let active = null;
  let previous = null;
  const finish = () => {
    if (active) events.push(active);
    active = null;
  };

  for (const row of rows) {
    const time = row.time_s;
    if (previous !== null && time - previous > config.maxGap + 1e-9) {
      gaps.push({ after_s: previous, before_s: time });
      finish();
      candidate = null;
    }
    const result = inspect(row, config);
    trace.push(result);
    const key = result.kind + ":" + (result.side ?? "");
    if (candidate?.key !== key) candidate = { key, since: time };

    if (active?.key === key) {
      active.end_s = time;
      const magnitude = Math.abs(result.residual ?? 0);
      if (magnitude > active.peak_yaw_error_rad_s) active.peak_yaw_error_rad_s = magnitude;
    } else if (active && time - active.end_s + 1e-9 >= config.releaseSeconds) {
      finish();
    }

    if (!active && result.kind !== "nominal" && time - candidate.since + 1e-9 >= config.engageSeconds) {
      active = {
        kind: result.kind, side: result.side, key,
        start_s: candidate.since, detected_s: time, end_s: time,
        peak_yaw_error_rad_s: Math.abs(result.residual ?? 0),
        reasons: result.reasons
      };
    }
    previous = time;
  }
  finish();
  return { events: events.map(({ key, ...event }) => event), gaps, trace };
}

export function yawBaseline(rows, settings = {}) {
  const { track, yawThreshold, engageSeconds, maxGap } = { ...defaults, ...settings };
  let start = null;
  let previous = null;
  let end = null;
  const events = [];
  const close = () => {
    if (start !== null && end - start + 1e-9 >= engageSeconds) {
      events.push({ start_s: start, end_s: end });
    }
    start = null;
  };
  for (const row of rows) {
    if (previous !== null && row.time_s - previous > maxGap + 1e-9) close();
    const { wheel_left_mps: left, wheel_right_mps: right, gyro_rad_s: gyro } = row;
    if ([left, right, gyro].every((value) => value !== null) && Math.abs((right - left) / track - gyro) >= yawThreshold) {
      start ??= row.time_s;
      end = row.time_s;
    } else {
      close();
    }
    previous = row.time_s;
  }
  close();
  return events;
}
