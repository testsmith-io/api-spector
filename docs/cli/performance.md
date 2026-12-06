# Performance Testing from the CLI

The `api-spector perf` command runs saved performance plans headless, so you can load test in CI. It can also distribute a run across local workers and remote agents.

## List plans

```bash
api-spector perf list --workspace ./project.spector
```

## Run a plan

```bash
api-spector perf run "Checkout load" --workspace ./project.spector
```

The plan (target, pattern, think time, thresholds) comes from the workspace. The exit code is non-zero when a threshold fails or the run errors.

### Common options

| Option | Description |
|---|---|
| `--workspace <path>` | Workspace `.spector` file or its folder **(required)** |
| `--environment <name>` | Environment to activate (also `--env`) |
| `--out <path>` | Write a report: `.html` for the full report, `.json` for the raw result |
| `--json` | Print the full result as JSON to stdout |
| `--quiet` | Suppress the live progress line |

### Load-profile overrides

Override the plan's load for this run: `--pattern`, `--vus`, `--duration` (e.g. `30`, `90s`, `5m`), `--ramp-up`, `--ramp-down`, `--requests`, `--rate`, `--max-vus`, `--start-users`, `--step-users`, `--step-duration`, `--max-users`, `--timeout`, `--think` (e.g. `2` or `1-3`), and `--threshold "<metric> <op> <value>"` (repeatable; replaces the plan's gates).

---

## Distributed load

Spread a single run across local worker processes and/or remote agents. The load is divided into **equal shards** (each stage target, the concurrency cap, and the fixed-count total are split so the shards sum back to the plan), and the shard results are merged into one; latencies are combined as histograms so percentiles stay accurate.

| Option | Description |
|---|---|
| `--workers <n>` | Split the load across `n` shards in this process |
| `--node <url>` | A remote agent to offload a shard to (repeatable) |
| `--token <secret>` | Bearer token sent to every `--node` |

```bash
api-spector perf run "Checkout load" \
  --workspace ./project.spector \
  --workers 4 \
  --node http://gen-a.internal:8787 \
  --node http://gen-b.internal:8787 \
  --token my-shared-secret \
  --out report.html
```

This runs 6 shards (4 local + 2 remote); each generates one sixth of the load. A single `--node` with no `--workers` offloads the whole run to that one agent.

> CLI `--workers` shards run in one process (great for I/O-bound load on a single core). For multi-core or multi-machine scaling, use `--node` agents.

Resolved environment values and secret-manager configuration are sent with each shard, so remote agents need no keychain access.

## Run an agent

On each load-generator machine, start an agent and leave it running:

```bash
api-spector perf agent --port 8787 --token my-shared-secret
```

| Option | Description |
|---|---|
| `--port <n>` | Port to listen on **(required)** |
| `--token <secret>` | Bearer token required on every request **(required)** |
| `--host <addr>` | Bind address (default `0.0.0.0`) |

The agent runs request scripts and connects to the plan's target URLs, so a token is mandatory and it should run only on a **trusted network** (put it behind TLS or a private tunnel for sensitive traffic). It serves one shard at a time and stops the current shard if the coordinator disconnects.

See [Performance Testing](../gui/performance-testing.md) for the desktop UI and a fuller explanation of how the load is divided and the report is produced.
