# Live runs: what the shared stream must carry

From the thread "Plan live run streaming to Cosmos" (proposal, not approved yet; doc
https://claude.ai/artifact/9SeQDwK2qW9uYPesPvQ2Fu). Requirements for the generic stream of spec 15, so live
runs can reuse it. Names are suggestions; the shapes matter.

- Stream key: kind `sample` + id (run slug, eval file path, sample id, epoch). A run-level stream (kind `run`)
  carries sample started/finished and counts. Agent traces are kind `mention`.
- Writers: a run's uploader (API token with the uploader role, later a CI OIDC token), not only agents.
- Batches: gzip NDJSON, up to about 1 MB or 500 events, one per 2 seconds per sample. The writer sends its own
  sequence numbers and the server ignores ones it already has, so a retried batch is safe.
- Event payload: opaque JSON (an Inspect event, with chat messages sent once and referred to by id). The
  server does not interpret it at write time; a debounced worker job parses a sample's events so far.
- Secret scan on every batch on the server (`cosmos.scan`), as for blobs. A hit refuses the batch and closes
  the stream with the pattern's name, never the match.
- Readers get parsed rows, not raw events: the read-after-cursor for a sample returns new messages, branches
  and interventions. The SSE endpoint only needs to say "stream X moved to sequence N".
- Lifetime: a sample's events are deleted when the run's final parse lands; a stream with no writes for a set
  time is marked stalled. Size cap per stream.
- Run status `running` (new enum value), with samples in states not started, running, done, failed.
- Migrations for live runs start at 0032.
