# RoverTrace

[**Launch the live demo**](https://jefinjans.github.io/rover-trace/) to replay a fault in your browser. No installation or account is required.

RoverTrace replays drivetrain telemetry from a differential-drive rover and shows the evidence behind each diagnostic event. A stalled wheel, a frozen encoder, and a spinning tire all affect odometry. Comparing wheel speed, yaw rate, and per-motor current helps distinguish some of those cases when reviewing a run.

![RoverTrace replay highlights a stalled wheel, then changes the diagnosis to unresolved when motor current is masked.](docs/demo.gif)

The same synthetic run is replayed twice. With current data, RoverTrace flags a likely stall. With current masked, the remaining signals support an unresolved event.

ROS 2's differential-drive controller uses joint feedback for odometry. Research has demonstrated motor-current and IMU methods for slip detection, and Bosch Research provides general ROS bag fault injection. RoverTrace contributes a small, ROS-independent workflow for **replaying and triaging several drivetrain faults, testing what changes when current data is removed, and documenting when the cause remains unresolved**. [ROS 2 controller documentation](https://control.ros.org/jazzy/doc/ros2_controllers/diff_drive_controller/doc/userdoc.html) · [Motor-current slip detection](https://iris.poliba.it/handle/11589/262359) · [IMU slip detection](https://ieeexplore.ieee.org/abstract/document/11098286) · [ROS bag fault injection](https://github.com/boschresearch/rosbag-fault-injection)

## Run locally

Requires Node.js 22 or newer. No package installation is needed.

```sh
npm run demo
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). Select **One wheel is obstructed**, then click its diagnostic event to jump to the triggering sample. Notice that encoder yaw and gyro yaw agree while current climbs and one wheel stops. Enable **Mask motor current** and replay the same interval. The diagnosis changes to unresolved because the remaining signals no longer provide enough evidence for the stall rule.

Select **Both wheels slip equally** to see an observability limit. Losing the same ground speed on each side preserves the yaw difference. The two encoders and yaw gyro provide no independent longitudinal speed measurement.

## Command line

```sh
node cli.mjs sample stall bench-demo.csv
node cli.mjs analyze bench-demo.csv 0.304327 report.json
npm run benchmark
npm test
```

Use the track width printed by `sample` for a different seed. Omit the report path to print JSON to the terminal. The CLI refuses to overwrite an existing output file. The browser also imports CSV and exports telemetry and JSON reports. If **Mask motor current** is enabled, its exports reflect the masked view.

## Telemetry format

CSV with a header and at least two samples. Numeric cells must be unquoted. Time is in seconds on a common clock, with strictly increasing timestamps. Use signed forward-positive wheel speed and counterclockwise-positive gyro yaw. Record the magnitude of each motor's measured current. Leave a cell empty if its sample is missing.

| Column | Signal |
| --- | --- |
| `time_s` | Sample timestamp |
| `command_left_mps`, `command_right_mps` | Commanded wheel-rim speeds in m/s |
| `wheel_left_mps`, `wheel_right_mps` | Encoder-derived wheel-rim speeds in m/s |
| `gyro_rad_s` | IMU yaw rate in rad/s |
| `current_left_a`, `current_right_a` | Per-motor current magnitude in A |

For a bench rover, convert encoder count differences using `2π × wheel radius × Δcount / (counts per wheel revolution × Δt)`. Measure the wheel center-to-center spacing. Log the synchronized signals at 50 Hz when possible, and inspect time alignment, encoder polarity and gyro bias using clean straight runs and turns before interpreting events.

## Diagnostic model

```mermaid
flowchart LR
    A[Telemetry CSV] --> B[Validate timestamps and numeric channels]
    B --> C[Compare encoder yaw, IMU yaw, command, and current]
    C --> D[Apply time persistence and split at logger gaps]
    D --> E[Localized event, unresolved event, or missing data]
    E --> F[Replay with evidence and export JSON]
```

Encoder yaw is `(right wheel speed − left wheel speed) / track width`. The gyro difference is a residual. Estimating ground speed for one wheel from gyro yaw assumes the opposite wheel's encoder approximates its ground speed. That assumption, wheel-command agreement, and motor current contribute separate pieces of evidence.

| Output | Default evidence |
| --- | --- |
| Likely stall or obstruction | Commanded wheel nearly stationary, yaw agreement, at least 1.25 A |
| Likely encoder freeze | Encoder near zero under command, gyro implies continued motion, current in the nominal band |
| Likely wheel slip | Wheel above commanded speed, gyro implies lower ground speed, current at most 0.32 A |
| Unresolved sensor disagreement | Yaw residual or near-zero speed under command without sufficient evidence for a specific cause |
| Missing telemetry | At least one required motion channel has blank values |
| Logger gap | More than 200 ms between adjacent rows |

An event needs at least 180 ms of consistent evidence. The release window merges brief interruptions up to 220 ms, and an event reports the last sample that supported it. Time gaps break persistence. The numerical rules are initial values for the synthetic rover and live in `src/replay.mjs`.

## Synthetic benchmark

The scenario generator varies affected side, direction, track width, drive profile, fault timing, severity and noise across seeded runs. Faults are injected at the simulated motion or telemetry level. The comparator flags sustained encoder/gyro yaw disagreement using the same threshold, minimum duration and gap cutoff. It has no fault class or side output. An event counts as a hit if it overlaps a labeled interval, and a class match also requires the expected side where applicable.

Default benchmark results use 24 seeds per scenario. Each numeric column gives the number of matching runs out of 24.

| Scenario | Yaw-only hits | RoverTrace hits | Correct triage | Correct triage with current masked |
| --- | ---: | ---: | ---: | ---: |
| Clean drive and turns (false alarms) | 0 | 0 | — | — |
| One-sided slip | 24 | 24 | 24 | 0 |
| Stall | 0 | 24 | 24 | 0 |
| Encoder freeze | 24 | 24 | 24 | 0 |
| Missing encoder data | 0 | 24 | 24 | 24 |
| Gyro bias (unresolved) | 24 | 24 | 24 | 24 |
| Obstruction without current (unresolved) | 0 | 24 | 24 | 24 |
| Symmetric slip | 0 | 0 | 0 | 0 |
| Logger pause | 0 | 24 | 24 | 24 |

For supported sample-level faults the mean recognition delay was 180 ms, consistent with the persistence setting. These are controlled synthetic tests with fault signatures chosen to exercise the rules. Actual runtimes, faults near the thresholds, and overlapping failures can produce different outcomes.

## Bench validation plan

1. Log several clean straight drives and turns. Measure yaw residuals and per-motor current across normal loads, directions and speeds.
2. Keep those traces separate from the validation runs. Calibrate geometry, sensor timing, and current bands with the first set.
3. Collect independent ground truth such as timestamped video for a controlled low-speed slip event. For an encoder freeze, start by freezing the channel in a copy of a clean log and keep the original as the control.
4. Report per-fault event precision, recall, detection delay and wrong-side assignments on the held-out runs. Include turns, starts, braking and both-wheel slip.

RoverTrace is an offline diagnostic prototype. It has no connection to the motor control loop. Low current and wheel overspeed may be absent in real slip, a frozen encoder may hold a nonzero speed, and overlapping faults or time skew can imitate the modeled signatures. External ground-speed sensing is needed to validate symmetric slip.
