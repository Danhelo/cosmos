# Live runs: watch an eval while it runs

With the cosmos plugin for Inspect switched on, a run appears in cosmos when it starts, its samples fill in as
they run, and the upload at the end replaces everything with the finished logs. The plugin is off unless you
switch it on. The server must have live runs switched on too (`COSMOS_LIVE_RUNS=true`; off by default): while
they are off, the plugin prints one line saying the server refused to open a live run and the eval goes on
without streaming. The contract is [`docs/specs/21-live-runs.md`](specs/21-live-runs.md) and the "v2: Live
runs" section of [`SPEC.md`](SPEC.md).

## Switch it on

Install the plugin next to Inspect, in the environment that runs your evals:

```bash
uv pip install 'cosmos-evals[inspect]'      # or: pip install 'cosmos-evals[inspect]'
cosmos login --url https://cosmos.example.org   # or set COSMOS_URL and COSMOS_TOKEN
export COSMOS_STREAM=1
inspect eval my_task.py --model ...            # or eval() from Python
```

The terminal shows `cosmos: live at https://cosmos.example.org/runs/<slug>` once, when the first task starts.
`cosmos doctor` says whether the plugin is installed and what would switch it on (it prints no secret).

Then upload the folder as usual. The upload continues the live run instead of making a second one when the
folder's `manifest.json` has `live_run`, when `COSMOS_LIVE_RUN` is set, or with `--live-run <slug>`:

```bash
cosmos upload logs/ --live-run <slug>
```

### A runner that starts its evals in subprocesses

One invocation is one live run. A process that finds `COSMOS_LIVE_RUN` and `COSMOS_RUN_KEY` set joins that run
and never ends it; the plugin sets both for the processes an eval starts. A runner that starts its evals itself
(as ma-auto-evals' `experiments.run` does) opens the run first and ends it afterwards:

```bash
eval "$(cosmos live open --manifest runs/today/manifest.json --samples-total 36)"
export COSMOS_LIVE_ROOT=runs/today     # the folder you will upload, so samples are named as the upload names them
...start the evals...
cosmos live end                         # or --state cancelled / --state error
cosmos upload runs/today
```

`cosmos live open` prints exactly two lines on stdout, `export COSMOS_LIVE_RUN=<slug>` and
`export COSMOS_RUN_KEY=<key>`, and everything else on stderr. This is the only place the run key is printed.

## What is sent

- When the run opens: a manifest built as `cosmos upload` builds one (git commit, branch, and so on, or the
  `manifest.json` in `COSMOS_LIVE_ROOT`), the Inspect and plugin versions, and how many samples to expect.
- For each log: its header (the eval spec), with its first sample.
- For each sample: that it started and how it ended, and each of its events as the log will hold it. A model
  event's input repeats the whole conversation; on the wire each message and tool definition travels once per
  sample and is referred to after that.
- Requests carry the run key, which opens that one run and nothing else, and stops working 24 hours after the
  run ends.

## What is never sent

- A model call's raw provider request and response (`call`). The final upload has it.
- Anything that looks like a secret. Each event is scanned before it leaves, with the same patterns as
  `cosmos upload`. A hit ends that sample's stream: it prints one line naming the pattern, never the match, and
  the server is told the sample was dropped. The eval goes on, and the upload's own scan sees the log.
- Your API token or the run key, in any output or log line.

## When cosmos is down

Nothing changes for the eval. The plugin never blocks it and never raises into it:

- If the run cannot be opened (cosmos down, slower than 10 seconds, or refusing), you get one warning line and
  no stream; the eval runs as without the plugin.
- A request that fails is tried three times with a short backoff; then the stream of the samples in it ends,
  with one warning line. Samples that start later try again.
- If cosmos cannot be reached at all (a restart or a deploy: the connection is refused, or the proxy in front
  of it answers 502, 503 or 504), the plugin keeps trying for up to 5 minutes, without a warning, and what
  the eval adds meanwhile waits in the queue. When cosmos is back, everything arrives in order and nothing is
  lost. Past 5 minutes the stream of the samples in the waiting request ends, with one warning line.
- If too much waits to be sent (10,000 events or 64 MB), the stream of the sample whose event does not fit
  ends, with one warning line.
- If the project is over its storage quota, cosmos refuses the events with HTTP 507. That is an answer, not
  an outage: it is not tried again. The run's stream ends with one warning line, nothing more is sent, and the
  eval goes on. The upload at the end will be refused for the same reason unless space is freed first (delete
  runs, or ask an admin to raise the quota).
- The plugin never waits for cosmos at a sample's or a task's end. At the run's end it waits at most 10
  seconds in all for what is queued and for telling cosmos the run ended.

The run page then shows what arrived, and the upload at the end replaces it with the whole run. A live run
that never gets its upload is marked stalled, and closed as partial after a week.
