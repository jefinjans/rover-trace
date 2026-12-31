import { defaults, labels, parseCsv, replay, toCsv } from "../src/replay.mjs";
import { scenarios, simulate, withoutCurrent } from "../src/scenarios.mjs";

const $ = (id) => document.getElementById(id);
const canvas = $("chart");
const ctx = canvas.getContext("2d");
const track = $("track");
const scrub = $("scrub");
const colors = ["#62e1c1", "#99b4ff"];
const leftMargin = 56;
const rightMargin = 15;
const seconds = (value) => value.toFixed(2) + " s";
const format = (value, unit) => value == null ? "—" : value.toFixed(3) + " " + unit;

let rawRows, rows, result, events, source, start, end, analyzedTrack;
let active = null;
let animation = 0;
let inFlight = 0;

for (const [key, label] of Object.entries(scenarios)) $("scenario").add(new Option(label, key));
$("scenario").value = "slip";

function eventName(event) {
  return (labels[event.kind] ?? "Logger gap") + (event.side ? " · " + event.side : "");
}

function draw() {
  if (!result) return;
  const { width, height } = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.scale(ratio, ratio);
  const x = (time) => leftMargin + (time - start) / (end - start) * (width - leftMargin - rightMargin);
  const groups = [
    ["Wheel speed (m/s)", (row) => row.wheel_left_mps, (row) => row.wheel_right_mps, 0.5],
    ["Yaw rate (rad/s)", (_row, index) => result.trace[index].yaw, (row) => row.gyro_rad_s, 0.5],
    ["Motor current (A)", (row) => row.current_left_a, (row) => row.current_right_a, 0.5]
  ];
  const panelHeight = (height - 28) / groups.length;
  ctx.font = "11px Consolas, monospace";
  for (const [group, [label, first, second, floor]] of groups.entries()) {
    const top = group * panelHeight + 26;
    const bottom = (group + 1) * panelHeight - 4;
    let low = 0;
    let high = floor;
    for (const [index, row] of rows.entries()) {
      for (const value of [first(row, index), second(row, index)]) {
        if (value !== null) {
          low = Math.min(low, value);
          high = Math.max(high, value);
        }
      }
    }
    low = Math.floor(low * 2) / 2;
    high = Math.ceil(high * 2) / 2;
    const y = (value) => bottom - (value - low) / (high - low) * (bottom - top);
    ctx.fillStyle = "#a4b4cb";
    ctx.textAlign = "left";
    ctx.fillText(label, leftMargin, top - 9);
    for (const event of events) {
      ctx.fillStyle = event.kind === "gap" ? "#adbac53b" : "#ffc18b29";
      ctx.fillRect(x(event.start_s), top, Math.max(2, x(event.end_s) - x(event.start_s)), bottom - top);
    }
    ctx.strokeStyle = "#2b405c";
    ctx.lineWidth = 1;
    ctx.textAlign = "right";
    for (const value of [low, (high + low) / 2, high]) {
      ctx.beginPath();
      ctx.moveTo(leftMargin, y(value));
      ctx.lineTo(width - rightMargin, y(value));
      ctx.stroke();
      ctx.fillStyle = "#a4b4cb";
      ctx.fillText(value.toFixed(2), leftMargin - 6, y(value) + 4);
    }
    for (const [series, getValue] of [first, second].entries()) {
      ctx.beginPath();
      ctx.strokeStyle = colors[series];
      ctx.lineWidth = 1.5;
      ctx.setLineDash(series === 1 ? [4, 3] : []);
      let previous = null;
      for (const [index, row] of rows.entries()) {
        const value = getValue(row, index);
        if (value === null) {
          previous = null;
        } else {
          const connected = previous !== null && row.time_s - previous <= defaults.maxGap + 1e-9;
          if (connected) ctx.lineTo(x(row.time_s), y(value));
          else ctx.moveTo(x(row.time_s), y(value));
          previous = row.time_s;
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  ctx.fillStyle = "#a4b4cb";
  ctx.textAlign = "center";
  for (let tick = 0; tick <= 4; tick++) {
    const time = start + (end - start) * tick / 4;
    ctx.fillText(time.toFixed(1) + "s", x(time), height - 8);
  }
  updateCursor();
}

function sampleIndex(time) {
  let lower = 0;
  let upper = rows.length - 1;
  while (lower < upper) {
    const mid = Math.ceil((lower + upper) / 2);
    if (rows[mid].time_s > time) upper = mid - 1;
    else lower = mid;
  }
  return lower;
}

function updateCursor() {
  const time = Number(scrub.value);
  const index = sampleIndex(time);
  const row = rows[index];
  const stale = time - row.time_s > defaults.maxGap;
  const width = canvas.getBoundingClientRect().width;
  $("cursor").style.left = leftMargin + (time - start) / (end - start) * (width - leftMargin - rightMargin) + "px";
  $("time").textContent = seconds(time);
  scrub.setAttribute("aria-valuetext", seconds(time));
  const values = [
    row.wheel_left_mps, row.wheel_right_mps,
    result.trace[index].yaw, row.gyro_rad_s, row.current_left_a, row.current_right_a
  ];
  for (const [i, unit] of ["m/s", "m/s", "rad/s", "rad/s", "A", "A"].entries()) {
    $("readings").children[i].lastElementChild.textContent = format(stale ? null : values[i], unit);
  }
}

function selectEvent(index, button) {
  stop();
  active?.setAttribute("aria-pressed", "false");
  active = button;
  button.setAttribute("aria-pressed", "true");
  const event = events[index];
  scrub.value = event.detected_s ?? event.end_s;
  updateCursor();
  $("evidence").hidden = false;
  $("event-title").textContent = eventName(event);
  $("event-time").textContent = seconds(event.start_s) + " to " + seconds(event.end_s) +
    (event.detected_s === undefined ? "" : " · flagged at " + seconds(event.detected_s));
  $("reasons").replaceChildren(...event.reasons.map((reason) => {
    const line = document.createElement("li");
    line.textContent = reason;
    return line;
  }));
}

function analyze(settings) {
  rows = $("mask").checked ? withoutCurrent(rawRows) : rawRows;
  result = replay(rows, settings);
  analyzedTrack = settings.track;
  events = [...result.events, ...result.gaps.map((gap) => ({
    kind: "gap", start_s: gap.after_s, end_s: gap.before_s,
    reasons: ["The time between adjacent samples exceeded 200 ms."]
  }))].sort((a, b) => a.start_s - b.start_s);
  $("source").textContent = source + " · " + rows.length.toLocaleString() + " samples" +
    ($("mask").checked ? " · motor current masked" : "");
  $("event-count").textContent = events.length ? events.length + (events.length === 1 ? " event" : " events") : "No events detected in this run.";
  $("evidence").hidden = true;
  active = null;
  $("events").replaceChildren(...events.map((event, index) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.textContent = seconds(event.start_s) + " · " + eventName(event);
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => selectEvent(index, button));
    li.append(button);
    return li;
  }));
  draw();
}

function load(nextRows, name, settings) {
  stop();
  rawRows = nextRows;
  source = name;
  start = rawRows[0].time_s;
  end = rawRows.at(-1).time_s;
  scrub.min = start;
  scrub.max = end;
  scrub.value = start;
  track.value = settings.track.toFixed(6);
  analyze({ track: track.valueAsNumber });
}

function stop() {
  cancelAnimationFrame(animation);
  animation = 0;
  $("play").textContent = "Play replay";
}

function demo() {
  inFlight++;
  $("file").value = "";
  const { rows: samples, settings } = simulate($("scenario").value);
  load(samples, "Synthetic demo", settings);
  $("error").hidden = true;
}

function download(name, body, type) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

for (const name of ["Left encoder", "Right encoder", "Encoder yaw", "Gyro yaw", "Left current", "Right current"]) {
  const card = document.createElement("div");
  const term = document.createElement("dt");
  term.textContent = name;
  card.append(term, document.createElement("dd"));
  $("readings").append(card);
}
$("play").addEventListener("click", () => {
  if (animation) return stop();
  if (+scrub.value >= end) scrub.value = start;
  const origin = +scrub.value;
  const wallClock = performance.now();
  const advance = (now) => {
    scrub.value = Math.min(end, origin + (now - wallClock) / 1000);
    updateCursor();
    if (+scrub.value < end) animation = requestAnimationFrame(advance);
    else stop();
  };
  $("play").textContent = "Pause replay";
  animation = requestAnimationFrame(advance);
});
scrub.addEventListener("input", () => { stop(); updateCursor(); });
canvas.addEventListener("click", (event) => {
  const fraction = (event.offsetX - leftMargin) / (canvas.clientWidth - leftMargin - rightMargin);
  scrub.value = Math.max(start, Math.min(end, start + fraction * (end - start)));
  stop();
  updateCursor();
});
$("scenario").addEventListener("change", demo);
$("mask").addEventListener("change", () => analyze({ track: analyzedTrack }));
track.addEventListener("change", () => {
  if (!track.checkValidity()) {
    $("error").textContent = "Enter a track width of at least 0.001 m.";
    $("error").hidden = false;
    return;
  }
  analyze({ track: track.valueAsNumber });
  $("error").hidden = true;
});
$("file").addEventListener("change", async () => {
  const file = $("file").files[0];
  if (!file) return;
  const token = ++inFlight;
  try {
    if (file.size > 5_000_000) throw new Error("The browser demo accepts CSV files up to 5 MB. Use the CLI for longer logs.");
    const contents = await file.text();
    if (token !== inFlight) return;
    const settings = { track: Math.max(0.001, track.valueAsNumber || defaults.track) };
    load(parseCsv(contents), file.name, settings);
    $("scenario").selectedIndex = -1;
    $("error").hidden = true;
  } catch (error) {
    if (token !== inFlight) return;
    $("error").textContent = error.message;
    $("error").hidden = false;
  } finally {
    if (token === inFlight) $("file").value = "";
  }
});
$("save-csv").addEventListener("click", () => download("rover-trace.csv", toCsv(rows), "text/csv"));
$("save-report").addEventListener("click", () => {
  const { events, gaps } = result;
  download("rover-trace.json", JSON.stringify({ source, sample_count: rows.length,
    track_m: analyzedTrack, current_masked: $("mask").checked, events, gaps }, null, 2), "application/json");
});
const observer = new ResizeObserver(draw);
observer.observe(canvas);
demo();
