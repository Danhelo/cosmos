# 13 Tags, and annotations from L2

Status: built (in 2.0.0; contract in [SPEC.md](../SPEC.md)) · Depends on: [08](08-researcher-ux.md) (the tag vocabulary of highlights),
[05](05-agents.md) (agents as authors), [04](04-mcp-server.md) (MCP tools) · Migration: `0021_tags`

## Goal

Researchers and agents mark runs, samples, branches and messages with short tags (`off-dose`,
`realism-break`) and find them again by tag. L2 keeps its own comments and tags next to its logs
(`annotations.jsonl`, L2 spec §6.2); they show up in cosmos with L2 as their author, and importing them twice
changes nothing.

Tags help people and L2 find their way around runs. They are not evidence: nothing in specs 11 or 12 counts
them.

## Design

### Tags

- A tag is a short label (the highlight tags' rule, `TAG_PATTERN` in `cosmos.highlights`: lower case, starting with a letter or digit,
  then `a-z0-9._:-`, at most 40 characters) on one
  target: a run, a sample, a branch (`sample_id` and branch key) or a message (`sample_id`, branch key and
  `seq`). The same tag on the same target once per author.
- The project's tag vocabulary (`project_tags`, with its colours and descriptions) is shared with highlights.
  A tag outside the vocabulary is allowed and shown in gray, as on the highlights board.
- Who: any member tags and untags their own tags; an agent's tags belong to the agent, and its owner or an
  admin can remove them; admins can remove any.
- Shown as tag chips: in the run header, on each sample row of the Samples grid, in the sample header, on the
  branch in the Branches tab, and on a message in the transcript (beside its comment marker). Adding one uses
  the existing tag picker of highlights.

### Filters

- `tag:<name>` in the runs list and the Samples grid filter bar (a run or sample matches when it, or anything
  inside it, carries the tag; the chip says which), and in search.
- The project's tag vocabulary page lists each tag's count of uses, linked to the filtered lists.

### Annotations import

`POST /api/runs/{slug}/annotations` takes a list of annotation records and stores each as a comment or a tag:

```json
{"id": "a-17", "kind": "comment" | "tag", "target": {"type": "run" | "sample" | "branch" | "message",
 "variant": "m1-soft-B1", "epoch": 2, "branch": "branch-0", "seq": 14}, "body": "...", "tags": ["off-dose"],
 "author": "l2" | "<github login>", "at": "2026-11-05T12:00:00Z"}
```

- A target is resolved inside the run by variant and epoch (or scenario, condition and epoch), then branch and
  seq. One that cannot be resolved is reported back with its reason, and the rest are kept.
- `id` is the record's own id. A repeat import of the same `(run, id)` updates nothing and creates nothing.
- The author (decided 2026-11-07): `l2` maps to the agent the importing token belongs to (an agent
  token, spec 05). A GitHub login maps to a member only when it is the importer's own login. Any other login
  (a member or not) is kept as the importer's comment or tag, with the original author named in the text.
  Nobody can post in another member's name through an import.
- Comment bodies are secret-scanned like every comment. Text is rendered as text.
- L2 writes `annotations.jsonl` in this shape and `experiments.l2.share` posts it after the upload (open
  question 1).

## Contract

### Database (`0021_tags`)

`tags(id, project_id → projects on delete cascade, run_id → runs on delete cascade, target_type, target_id,
tag, author_id → users on delete set null, author_agent_id → agents on delete set null, via, created_at)`,
unique per person `(target_type, target_id, tag, author_id) WHERE author_id IS NOT NULL` and per agent
`(target_type, target_id, tag, author_agent_id) WHERE author_agent_id IS NOT NULL` (a deleted author's tags
never block another deletion), index `(project_id,
tag)`. `target_type` reuses `comment_target` without `range`; `target_id` follows comments' encoding.
`annotation_imports(run_id, external_id, comment_id?, tag_id?, created_at)`, primary key `(run_id,
external_id)`.

### API

- `GET /api/tags?target_type=&target_id=` → `{items: [Tag]}`; `POST /api/tags` `{target_type, target_id,
  tag}` → `Tag` (idempotent); `DELETE /api/tags/{id}`.
- `tag=` on `GET /api/runs`, `GET /api/runs/{slug}/samples` and `GET /api/search`; `Tag {id, tag, color,
  target_type, target_id, author, agent, created_at}`; `RunSummary.tags` and `SampleSummary.tags` (the tags on
  the run or sample itself).
- `POST /api/runs/{slug}/annotations` `{records: [...]}` → `{created, unchanged, problems: [{id, reason}]}`
  (uploader role, or an agent token of the project).

### MCP

`tag(target, tags)`, `untag(target, tag)`, `list_tags(target? | run?)`. An agent's tags are its own.

### Frontend

Tag chips and the picker as above; `tag:` in the filter bars; counts on the vocabulary page
(`/p/:project/settings/tags`). Built from the kit; the contrast check covers the chips at 1280 and 390 px.

## Acceptance

- Tags round-trip with author and time on all four target types, for a person and for an agent (L2-19 from
  cosmos's side).
- Permissions: members remove their own tags; an agent's owner or an admin removes an agent's; others get 403;
  outsiders 404.
- `tag:` filters runs, samples and search, including "carries it inside".
- Annotations: a fixture `annotations.jsonl` (comments and tags on all four target types, one unresolvable
  target) imports with the right authors (the importer's own login maps, another member's does not and is
  named in the text, `l2` is the agent); two identical imports at once both succeed; a second import reports
  everything unchanged; secret-scan hits are refused like any comment.
- `smoke_stack.py` checks the endpoints; `browser_check.cjs` adds a tag in the transcript and filters by it,
  at both widths.

## Deploy notes

Migration `0021_tags`. No new variables.

## Open questions

1. **L2's side.** `annotations.jsonl`, L2's `annotate` and `tag` tools, and posting them from
   `experiments.l2.share` are L2's (L2 spec §6.2, not built yet). The record shape above is cosmos's
   proposal; agree it with her before either side builds.
2. **Tags on highlights and tags on messages.** A highlight's tags stay on the highlight. Should tagging a
   message also offer "save as highlight"? Default: no; they are separate.
