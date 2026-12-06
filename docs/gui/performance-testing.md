# Performance Testing

> Performance testing is **Beta** and opt-in. Enable it in **Settings → General → Performance testing**; a **Performance** tab then appears in the left sidebar.

Load test a single request, a collection/folder run in order (a *sequence*), or a Flow. A plan defines the target, a load pattern, think time, and optional pass/fail thresholds. Runs execute in a separate process so the app stays responsive, and results can be exported as a self-contained HTML report.

## Create a plan

1. Open the **Performance** tab and click **+ New Plan**
2. Pick a **target**: a request, a sequence (collection or folder), or a Flow
3. Choose a **load pattern** and its settings
4. Optionally set think time and thresholds
5. Click **Run load test**

Plans are stored in the workspace, so they travel with the project and are diffable in git.

## Load patterns

| Pattern | Model | Settings |
|---|---|---|
| Basic | Virtual users | VUs, ramp up, hold, ramp down |
| Stepping | Virtual users | start, step size, step duration, max users, ramp per step, hold at peak |
| Arrivals | Open (arrival rate) | iterations/sec, duration, concurrency cap |
| Fixed count | Virtual users | total iterations, VUs, ramp up, max-duration deadline |
| Custom | Virtual users | author your own stages (duration, target, ramp) |

A preview chart shows the shape and total duration before you run.

## Think time, timeout, thresholds

- **Think time** is a random pause between iterations (min to max seconds); shown for every pattern except Arrivals.
- **Timeout** aborts and fails any iteration that runs longer; `0` means no timeout.
- **Thresholds** are optional pass/fail gates on `iteration p95`, `iteration p99`, `request p95`, `error rate` (%), or `throughput` (iter/s). The run passes when every threshold is met.

---

## Distributed load testing

One machine can only generate so much load before its own CPU (TLS, JSON, scripts) becomes the bottleneck. Distributed mode spreads a single plan across **several load generators**: worker processes on your own machine and/or remote **agents** on other machines, all merged into one result.

It is fully optional. With it off, a plan runs in a single worker exactly as before.

### 1. Start an agent on each remote machine

On every machine you want to generate load from, run the agent from the CLI:

```bash
api-spector perf agent --port 8787 --token my-shared-secret
```

- A **token is required**: the agent runs request scripts and connects to whatever URL the plan targets, so it must never be exposed unauthenticated.
- The agent binds to `0.0.0.0:<port>` by default (use `--host` to restrict), serves **one shard at a time**, and keeps running until you stop it with `Ctrl+C`.
- Run agents only on a **trusted network**. The coordinator sends resolved environment values and secret-manager configuration to each agent so it does not need keychain access; put agents behind TLS or a private tunnel for anything sensitive.

### 2. Enable distribution on the plan

In the plan editor, tick **Distributed load** and configure:

| Field | Meaning |
|---|---|
| Local workers | Number of worker processes to run on **this** machine (use all CPU cores) |
| Remote agents | One row per agent: its URL (`http://host:8787`) and the token you started it with |

The header shows **N shards total** = local workers + remote agents.

Click **Test agents** to ping each agent's health endpoint; a `✓` means reachable, `◐` reachable but busy, `✗` unreachable (hover for the error). A run is **blocked** if any agent is unreachable, so you never start a skewed partial run.

### How the load is divided

The plan's load is split into **equal shards**, one per local worker and one per remote agent. Each shard runs the **same pattern and duration**, but its numbers are divided by the shard count:

- Every stage **target** (VUs for closed models, iterations/sec for Arrivals),
- the **concurrency cap** (`max VUs`), and
- the **fixed-count total** (for the Count pattern)

are split so the shards **sum back to the plan**. The split distributes any remainder to the lowest-numbered shards, so 10 VUs across 3 shards becomes `4, 3, 3`. Ramp timings and stage durations are **unchanged**: every shard ramps and holds on the same schedule, just at its slice of the load.

> Example: a plan of 100 VUs for 5 minutes with 2 local workers and 2 agents (4 shards) runs 25 VUs on each generator for 5 minutes.

### How the report is produced

While the run is in flight, the coordinator **merges live progress** from every shard into one view: iterations, active users, throughput, and the scheduled target are summed across shards.

When the run finishes, the shard results are merged into one:

- **Counts** (iterations, failures, status codes, bytes) are summed.
- **Latency percentiles** are merged from per-shard **histograms**, so p95/p99 stay accurate rather than being an average of averages.
- **Peak users** sum across shards, and the **duration** is the longest shard (they run in parallel).

The results view shows an **N shards** chip (hover for the per-shard iteration counts). The **Export HTML report** button writes a self-contained report that adds a **Distribution** section: how many shards ran, and a table of each shard's iterations, failures, and share of the total. The JSON export includes the same `shards` and `shardBreakdown` fields.

Stopping a distributed run stops every local worker and disconnects every agent (which stops its shard).

See also [Performance Testing from the CLI](../cli/performance.md) for running distributed loads headless in CI.
