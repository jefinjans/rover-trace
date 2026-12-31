import { readFile, writeFile } from "node:fs/promises";
import { parseCsv, replay, toCsv } from "./src/replay.mjs";
import { benchmark, scenarios, simulate } from "./src/scenarios.mjs";

const usage = `RoverTrace
  node cli.mjs sample <scenario> <output.csv> [seed]
  node cli.mjs analyze <input.csv> <track-width-m> [report.json]
  node cli.mjs benchmark [runs-per-scenario]
Scenarios: ${Object.keys(scenarios).join(", ")}`;
const [command, ...args] = process.argv.slice(2);

try {
  if (command === "sample" && args.length >= 2 && args.length <= 3) {
    const { rows, settings } = simulate(args[0], args[2] === undefined ? 7 : Number(args[2]));
    await writeFile(args[1], toCsv(rows), { flag: "wx" });
    console.log("Track width:", settings.track.toFixed(6), "m");
  } else if (command === "analyze" && args.length >= 2 && args.length <= 3) {
    const rows = parseCsv(await readFile(args[0], "utf8"));
    const track = Number(args[1]);
    const { events, gaps } = replay(rows, { track });
    const report = JSON.stringify({ sample_count: rows.length, track_m: track, events, gaps }, null, 2);
    if (args[2]) await writeFile(args[2], report + "\n", { flag: "wx" });
    else console.log(report);
  } else if (command === "benchmark" && args.length <= 1) {
    console.table(benchmark(args[0] === undefined ? 24 : Number(args[0])));
    console.log("For nominal runs, hits count false alarms. Symmetric slip is an observability control.");
  } else if (command === undefined || command === "--help") {
    console.log(usage);
  } else {
    throw new Error(usage);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
