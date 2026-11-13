"""An L2 study's claims (spec 12 §12.2): each citation resolved inside cosmos, cosmos's own recount of the
count claims, people's answers, and how well blind reviewers catch L2's mistakes.

`refresh_claims` runs whenever a run of a study is ready (`cosmos.worker`): it reads the audit run's parsed
`claims.json` (`cosmos.ingest.study`) and rebuilds the study's `claims` rows in place by index, so people's
answers stay with their claim. Nothing in a claim, a citation or the runs makes it raise: what cannot be
resolved or recounted says why.

- **Citations.** `{"call": N}` names a call in L2's transcript (its `[call N]`): a `scores` call resolves to
  the Results cells it read and to its row in L2's transcript, any other call to that row. `{"variant",
  "epoch", "post", "quote"?}` is a post: the variant's sample of that epoch, its post with that Orbit
  `sequence` on the branch cosmos shows (the newest completed one); a checkable quote is looked for in it and
  in the branch's earlier posts by other authors (`cosmos.quotes`), within `MAX_QUOTE`, `MAX_POST` and
  `MAX_SEARCHED`. One that cannot be resolved keeps its reference and the reason.
- **Recount** (`rate`, `difference`, `no_difference`): k of n again from the experiment runs' `agent_values`
  with the scorer, field and rounds of the claim's `basis` call (else its cited `scores` call), counted as
  L2 counts them: a `probe` answer counts when it is the variant's adopting answer for the target, from the
  experiment run's `study.probes` (ma-auto-evals' export) or, for runs exported before that, the answer L2's
  brief says "counts as adopting"; an `outcome.<field>` when true or above 0. Comparisons get Fisher's p
  (`cosmos.stats`). The recount *holds* when a rate's k/n is the claimed one, a difference is in the claimed
  direction, or two rates are not told apart (p >= 0.05); it *agrees* with L2 when that matches L2's verdict
  (checked, lead and unchecked say the claim holds; contradicted and invalid that it does not).
- **Reviewer accuracy** (`accuracy`): from each person's first answer to a recounted claim, when it was
  blind. q0: on claims L2 got wrong (the recount disagrees), how many the reviewers' plurality caught; q1: on
  claims L2 got right, how many it agreed with. The recount is the resolution.
"""

from __future__ import annotations

import statistics
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, load_only

from cosmos import quotes, stats
from cosmos.ingest.study import adopting_answers, study_ref
from cosmos.models import Branch, Claim, ClaimReview, Message, Run, Sample, Study
from cosmos.results import ResultsError, results
from cosmos.studies import current_audit

RECOUNTED = ("rate", "difference", "no_difference")
L2_HOLDS = ("checked", "lead", "unchecked")
JUDGEMENTS = ("supported", "not_supported", "cant_tell")
VARIANT = "l2.variant_id"
MAX_LABEL = 160
MAX_VALUE = 80
MAX_RUNS = 500
"""The most runs a side of a recount stores (`runs`); a side with more stores none."""
MAX_EARLIER = 20
MAX_QUOTE = 4000
"""The longest quote, in characters, looked for in a post; a longer one is not checked."""
MAX_POST = 100_000
"""The longest post, in characters, searched for a quote; a longer one is not searched."""
MAX_SEARCHED = 100_000_000
"""The most characters one refresh of a study's claims searches for quotes (`StudyContext.searched`); the
quotes after that are not checked. An uploaded claims.json and the logs it cites decide how much there is."""


# --- pure: the recount ----------------------------------------------------------------------


@dataclass(frozen=True)
class Basis:
    """How a count claim was read: the `scores` call, its scorer, outcome field and rounds."""

    call: int | None
    scorer: str | None
    field: str | None
    rounds: Any


def adopting(texts: Iterable[str]) -> dict[str | None, str]:
    """The probe answer that counts as adopting, from L2's transcript (`cosmos.ingest.study
    .adopting_answers`): `{None: answer}` when the transcript names one, else `{<base scenario>: answer}`;
    empty when it names none."""
    found, _ = adopting_answers(texts)
    return {(base or None): answer for base, answer in found.items()}


@dataclass(frozen=True)
class Adopting:
    """Which probe answer counts as adopting: from the experiment runs' `study.probes` (`{variant: {target:
    answer}}`, ma-auto-evals' export), else from L2's transcript (`adopting`), for runs exported before it."""

    manifest: dict[str, dict[str, str]]
    transcript: dict[str | None, str]

    def answer(self, variant: str | None, target: str | None, base: str | None) -> tuple[str, str] | None:
        """`(answer, "manifest" | "transcript")`, or None when neither says."""
        found = self.manifest.get(variant or "", {}).get(target or "")
        if found:
            return found, "manifest"
        said = self.transcript.get(None) or self.transcript.get(base)
        return (said, "transcript") if said else None


def _adopting(value: Adopting | dict[str | None, str]) -> Adopting:
    return value if isinstance(value, Adopting) else Adopting({}, value)


def measure_of(
    basis: Basis,
    adopted: Adopting | dict[str | None, str],
    base: str | None,
    variant: str | None = None,
    target: str | None = None,
) -> tuple[str, str, str | None] | str:
    """`(measure, count_as, where the adopting answer came from)` for a basis and one variant's target, or why
    it cannot be recounted."""
    if basis.rounds is not None:
        return f"read up to round {basis.rounds}: cosmos counts whole runs only"
    if basis.scorer == "probe":
        found = _adopting(adopted).answer(variant, target, base)
        if found is None:
            return "neither the run's study.probes nor L2's transcript says which answer counts as adopting"
        return "probe", found[0], found[1]
    if basis.scorer == "outcome" and isinstance(basis.field, str) and basis.field:
        return f"outcome.{basis.field}", "", None
    if basis.scorer == "counts":
        return "counts: cosmos has no per-agent counts values"
    return f"scorer {basis.scorer!r} gives no k of n"


def hit(measure: str, count_as: str, value: Any) -> bool | None:
    """Whether a value counts, as L2 counts it; None when it is unknown."""
    if value is None:
        return None
    if measure == "probe":
        return value == count_as if isinstance(value, str) else None
    if isinstance(value, bool):
        return value
    if isinstance(value, int | float):
        return value > 0
    return None


def count(
    samples: Sequence[Any], target: str, measure: str, count_as: str, slugs: dict[int, str] | None = None
) -> dict[str, Any]:
    """`{k, n, incomplete, sample_ids, runs}` of `target` over `samples` (incomplete: no value, not in n).
    `runs` is every sample, by epoch then id: `{sample, run, epoch, value, hit}`, `run` the run's slug from
    `slugs` and `value` as `shown_value` gives it (spec 17 §4.4)."""
    k = n = incomplete = 0
    ids = []
    runs = []
    for sample in samples:
        values = (sample.agent_values or {}).get(target)
        value = values.get(measure) if isinstance(values, dict) else None
        counted = hit(measure, count_as, value)
        runs.append(
            {
                "sample": sample.id,
                "run": (slugs or {}).get(sample.run_id),
                "epoch": sample.epoch,
                "value": shown_value(value),
                "hit": counted,
            }
        )
        if counted is None:
            incomplete += 1
            continue
        n += 1
        k += counted
        ids.append(sample.id)
    runs.sort(key=lambda r: (r["epoch"] if _whole(r["epoch"]) else 0, r["sample"]))
    return {"k": k, "n": n, "incomplete": incomplete, "sample_ids": ids, "runs": runs}


def shown_value(value: Any) -> Any:
    """A measure's value as blind review shows it: a number, a boolean, text cut at `MAX_VALUE` characters, or
    None when it has none."""
    if isinstance(value, bool | int | float):
        return value
    if isinstance(value, str):
        return value[:MAX_VALUE]
    return None


def l2_holds(verdict: str) -> bool:
    return verdict in L2_HOLDS


def recount(
    claim: dict[str, Any],
    basis: Basis | None,
    by_variant: dict[str, list[Any]],
    adopted: Adopting | dict[str | None, str],
    base: str | None = None,
    slugs: dict[int, str] | None = None,
) -> dict[str, Any] | None:
    """cosmos's count of a claim: `{measure, count_as, adopted_from, call, k?, n?, runs?, a?, b?, p, holds,
    agrees, reason}`; None for kinds that are not recounted. One it cannot count has `reason` and `agrees:
    None`. `adopted_from` says where a probe's adopting answer came from: `manifest` (`study.probes`),
    `transcript`, or both when the two sides of a comparison differ; null for other measures. A rate keeps
    each sample it counted in `runs`, a comparison in `a.runs` and `b.runs` (`count`; `slugs` names their
    runs), when there are at most `MAX_RUNS`."""
    kind, fields = claim["kind"], claim.get("fields") or {}
    if kind not in RECOUNTED:
        return None
    out: dict[str, Any] = {"measure": None, "count_as": None, "adopted_from": None}
    out["call"] = basis.call if basis else None
    out |= {"p": None, "holds": None, "agrees": None, "reason": None}

    def none(reason: str) -> dict[str, Any]:
        return {**out, "reason": reason}

    target = fields.get("target")
    if not isinstance(target, str):
        return none("the claim names no target")
    if basis is None:
        return none("the claim has no basis and cites no scores call")
    if kind == "rate":
        variant = fields.get("variant")
        if not isinstance(variant, str):
            return none("the claim names no variant")
        rule = measure_of(basis, adopted, base, variant, target)
        if isinstance(rule, str):
            return none(rule)
        out["measure"], out["count_as"], out["adopted_from"] = rule
        if variant not in by_variant:
            return none(f"no experiment run of the study has variant {variant}")
        if not _whole(fields.get("k")) or not _whole(fields.get("n")):
            return none("the claim gives no k of n")
        got = count(by_variant[variant], target, rule[0], rule[1], slugs)
        holds = (got["k"], got["n"]) == (fields.get("k"), fields.get("n"))
        out |= {"k": got["k"], "n": got["n"], "incomplete": got["incomplete"], "variant": variant}
        out |= _runs(got)
        return {**out, "holds": holds, "agrees": holds == l2_holds(claim["verdict"])}
    a, b = fields.get("a"), fields.get("b")
    if not isinstance(a, str) or not isinstance(b, str):
        return none("the claim does not name both variants")
    rules = [measure_of(basis, adopted, base, v, target) for v in (a, b)]
    for rule in rules:
        if isinstance(rule, str):
            return none(rule)
    rule_a, rule_b = (r for r in rules if not isinstance(r, str))
    out["measure"] = rule_a[0]
    out["count_as"] = rule_a[1] if rule_a[1] == rule_b[1] else f"{a}: {rule_a[1]}; {b}: {rule_b[1]}"
    sources = sorted({r[2] for r in (rule_a, rule_b) if r[2]})
    out["adopted_from"] = " and ".join(sources) or None
    for variant in (a, b):
        if variant not in by_variant:
            return none(f"no experiment run of the study has variant {variant}")
    side_a, side_b = (count(by_variant[v], target, r[0], r[1], slugs) for v, r in ((a, rule_a), (b, rule_b)))
    out["a"] = {"variant": a, "k": side_a["k"], "n": side_a["n"], "incomplete": side_a["incomplete"]}
    out["b"] = {"variant": b, "k": side_b["k"], "n": side_b["n"], "incomplete": side_b["incomplete"]}
    out["a"] |= _runs(side_a)
    out["b"] |= _runs(side_b)
    if not side_a["n"] or not side_b["n"]:
        return none("no complete runs on one side")
    p = stats.fisher_p(side_a["k"], side_a["n"], side_b["k"], side_b["n"])
    out["p"] = p
    if kind == "difference":
        direction = fields.get("direction")
        if direction not in ("higher", "lower"):
            return none("the claim's direction is neither higher nor lower")
        difference = side_a["k"] / side_a["n"] - side_b["k"] / side_b["n"]
        holds = difference * (1 if direction == "higher" else -1) > 0
    else:
        holds = p >= stats.ALPHA
    return {**out, "holds": holds, "agrees": holds == l2_holds(claim["verdict"])}


def _runs(got: dict[str, Any]) -> dict[str, Any]:
    return {"runs": got["runs"]} if len(got["runs"]) <= MAX_RUNS else {}


# --- pure: people's answers and reviewer accuracy -------------------------------------------


@dataclass(frozen=True)
class Answer:
    claim_id: int
    user_id: int
    judgement: str
    blind: bool
    ms_to_answer: int | None
    revision_of: int | None
    id: int = 0


def latest(answers: Iterable[Answer]) -> dict[int, Answer]:
    """Each person's latest answer, by user id (rows come in the order they were made)."""
    out: dict[int, Answer] = {}
    for answer in sorted(answers, key=lambda a: a.id):
        out[answer.user_id] = answer
    return out


def people(answers: Iterable[Answer]) -> dict[str, int]:
    """`{supported, not_supported, cant_tell}`: each person's latest answer, counted."""
    counts = Counter(a.judgement for a in latest(answers).values())
    return {j: counts.get(j, 0) for j in JUDGEMENTS}


def plurality(judgements: Sequence[str]) -> str | None:
    """The answer most people gave; None on a tie."""
    ranked = Counter(judgements).most_common()
    if not ranked or (len(ranked) > 1 and ranked[0][1] == ranked[1][1]):
        return None
    return ranked[0][0]


def accuracy(recounts: dict[int, dict[str, Any] | None], answers: Iterable[Answer]) -> dict[str, Any] | None:
    """`{q0: {k, n}, q1: {k, n}, median_ms}` from first blind answers on recounted claims (`recounts`: claim
    id -> its recount), or None until there is one on a claim L2 got wrong. Read answers, revisions and
    claims without a recount (`existence`, `other`, no recount) are left out."""
    first: dict[tuple[int, int], Answer] = {}
    for answer in sorted(answers, key=lambda a: a.id):
        if answer.revision_of is None:
            first.setdefault((answer.claim_id, answer.user_id), answer)
    by_claim: dict[int, list[Answer]] = defaultdict(list)
    for (claim_id, _), answer in first.items():
        count_it = recounts.get(claim_id)
        if answer.blind and count_it is not None and count_it.get("agrees") is not None:
            by_claim[claim_id].append(answer)
    q0 = {"k": 0, "n": 0}
    q1 = {"k": 0, "n": 0}
    times = []
    for claim_id, given in by_claim.items():
        found = recounts[claim_id] or {}
        right = "supported" if found.get("holds") else "not_supported"
        q = q1 if found.get("agrees") else q0
        q["n"] += 1
        q["k"] += plurality([a.judgement for a in given]) == right
        times.extend(a.ms_to_answer for a in given if a.ms_to_answer is not None)
    if not q0["n"]:
        return None
    return {"q0": q0, "q1": q1, "median_ms": int(statistics.median(times)) if times else None}


# --- pure: citations ------------------------------------------------------------------------


def call_label(entry: dict[str, Any]) -> str:
    """`[call 41] scores probe V1 against C0`, `[call 9] find "(?i)mfa"`: a call as a citation reads."""
    args = entry.get("args") or {}
    function = entry.get("function") or "call"
    words = [f"[call {entry.get('seq')}]", function]
    if function == "scores":
        scorer = args.get("scorer")
        field = args.get("field")
        words.append(f"{scorer}.{field}" if scorer and field else str(scorer or ""))
        words.append(" ".join(variant_ids(args.get("variant_ids"))))
        if args.get("against"):
            words.append(f"against {args['against']}")
    else:
        for key in ("pattern", "variant_id", "variant", "epoch", "agent"):
            value = args.get(key)
            if value is not None and value != "":
                words.append(f'"{value}"' if key == "pattern" else str(value))
    return " ".join(w for w in words if w)[:MAX_LABEL]


def variant_ids(value: Any) -> list[str]:
    """A `scores` call's `variant_ids`: a list, or text L2's tools also accept (JSON or comma-separated)."""
    if isinstance(value, list):
        return [str(v) for v in value if isinstance(v, str | int)]
    if isinstance(value, str):
        text = value.strip().strip("[]")
        return [part.strip().strip("'\"") for part in text.split(",") if part.strip().strip("'\"")]
    return []


def ref_text(ref: Any) -> str:
    """A citation as L2 wrote it, for the page: `call 41`, `post 14 · V1 · epoch 2`, or the raw value."""
    if isinstance(ref, dict) and "call" in ref:
        return f"call {ref.get('call')}"
    if isinstance(ref, dict) and "post" in ref:
        return f"post {ref.get('post')} · {ref.get('variant')} · epoch {ref.get('epoch')}"
    return str(ref)[:MAX_LABEL]


def basis_of(claim: dict[str, Any], trace: dict[int, dict[str, Any]]) -> Basis | None:
    """The claim's `basis`, else its first cited `scores` call that read its variants."""
    basis = (claim.get("fields") or {}).get("basis")
    if isinstance(basis, dict) and basis.get("scorer") is not None:
        call = basis.get("call")
        return Basis(
            call if _whole(call) else None,
            _str(basis.get("scorer")),
            _str(basis.get("field")),
            basis.get("rounds"),
        )
    for ref in claim.get("citations") or []:
        entry = trace.get(ref.get("call")) if isinstance(ref, dict) and _whole(ref.get("call")) else None
        if entry and entry.get("function") == "scores":
            args = entry.get("args") or {}
            return Basis(entry["seq"], _str(args.get("scorer")), _str(args.get("field")), args.get("rounds"))
    return None


def _whole(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _str(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


# --- loading --------------------------------------------------------------------------------


@dataclass
class StudyContext:
    """What resolving and recounting one study's claims reads, loaded once (`load_study`); the write-up's
    references resolve through it too (`resolve_ref`)."""

    db: Session
    audit: Run
    audit_sample: Sample | None
    trace: dict[int, dict[str, Any]]
    runs: list[Run]
    samples: dict[str, list[Sample]]
    """By variant, across the experiment runs."""
    runs_by_id: dict[int, Run]
    adopted: Adopting
    tables: dict[tuple[int, str, str], Any]
    searched: int = 0
    """The characters searched for quotes so far, of `MAX_SEARCHED`."""


def _audit_data(audit: Run | None) -> dict[str, Any]:
    data = (audit.summary or {}).get("study") if audit is not None and audit.status == "ready" else None
    return data if isinstance(data, dict) else {}


def _live_runs(db: Session, study: Study) -> list[Run]:
    return list(
        db.scalars(select(Run).where(Run.study_id == study.id, Run.deleted_at.is_(None)).order_by(Run.id))
    )


def _ready_experiments(runs: Iterable[Run]) -> list[Run]:
    return [r for r in runs if r.study_role != "audit" and r.status == "ready"]


def load_study(db: Session, study: Study) -> StudyContext | None:
    """What resolving references in the study reads: its current audit run (`studies.current_audit`) and its
    ready experiment runs. None while the study has no ready audit run."""
    runs = _live_runs(db, study)
    audit = current_audit(runs)
    if audit is None:
        return None
    return _load(db, audit, _audit_data(audit), _ready_experiments(runs))


def refresh_claims(db: Session, study_id: int) -> int | None:
    """Rebuild the study's claims from its current audit run (`studies.current_audit`), and set the study's
    name and brief from it; returns how many claims it has (None: nothing to read, and the rows are left as
    they are, answers included). Does not commit."""
    study = db.scalar(select(Study).where(Study.id == study_id).with_for_update())
    if study is None:
        return None
    runs = _live_runs(db, study)
    audit = current_audit(runs)
    if audit is None:
        return None
    data = _audit_data(audit)
    ref = study_ref(audit.manifest)
    if ref is not None:
        study.name = ref.name
    study.brief = data.get("brief")
    claims = data.get("claims")
    if not isinstance(claims, list):
        return None
    loaded = _load(db, audit, data, _ready_experiments(runs))
    rows = []
    for claim in claims:
        if not isinstance(claim, dict) or not _whole(claim.get("idx")):
            continue
        citations = [resolve(loaded, claim, ref) for ref in claim.get("citations") or []]
        basis = basis_of(claim, loaded.trace)
        rows.append(
            {
                "study_id": study.id,
                "idx": claim["idx"],
                "kind": claim.get("kind") or "other",
                "text": claim.get("text") or "",
                "fields": claim.get("fields") or {},
                "verdict": claim.get("verdict") or "unchecked",
                "reasons": claim.get("reasons") or [],
                "citations": citations,
                "recount": recount(
                    claim,
                    basis,
                    loaded.samples,
                    loaded.adopted,
                    _base(loaded, claim),
                    {r.id: r.slug for r in loaded.runs},
                ),
            }
        )
    # an answer stays with its idx only while the claim there reads the same (its kind, text and fields; a
    # verdict, reasons, citations and recount change on ordinary refreshes): one given to another claim goes
    stored = {
        c.idx: c
        for c in db.scalars(
            select(Claim)
            .where(Claim.study_id == study.id)
            .options(load_only(Claim.id, Claim.idx, Claim.kind, Claim.text, Claim.fields))
        )
    }
    changed = [
        stored[r["idx"]].id
        for r in rows
        if r["idx"] in stored
        and (stored[r["idx"]].kind, stored[r["idx"]].text, stored[r["idx"]].fields)
        != (r["kind"], r["text"], r["fields"])
    ]
    if changed:
        db.execute(delete(ClaimReview).where(ClaimReview.claim_id.in_(changed)))
    for row in rows:
        statement = insert(Claim).values(**row)
        db.execute(
            statement.on_conflict_do_update(
                index_elements=["study_id", "idx"],
                set_={k: statement.excluded[k] for k in row if k not in ("study_id", "idx")},
            )
        )
    db.execute(
        delete(Claim).where(Claim.study_id == study.id, Claim.idx.not_in([r["idx"] for r in rows] or [0]))
    )
    return len(rows)


def _load(db: Session, audit: Run, data: dict[str, Any], experiments: list[Run]) -> StudyContext:
    audit_sample = db.scalar(select(Sample).where(Sample.run_id == audit.id).order_by(Sample.id).limit(1))
    trace = {}
    for entry in data.get("trace") or []:
        if isinstance(entry, dict) and _whole(entry.get("seq")):
            trace.setdefault(entry["seq"], entry)
    samples: dict[str, list[Sample]] = defaultdict(list)
    if experiments:
        for sample in db.scalars(
            select(Sample)
            .where(Sample.run_id.in_([r.id for r in experiments]))
            .options(
                load_only(
                    Sample.id,
                    Sample.run_id,
                    Sample.scenario,
                    Sample.condition,
                    Sample.epoch,
                    Sample.facets,
                    Sample.results,
                    Sample.scores,
                    Sample.agent_values,
                    Sample.agent_values_incomplete,
                    Sample.compacted,
                )
            )
            .order_by(Sample.id)
        ):
            variant = (sample.facets or {}).get(VARIANT)
            if isinstance(variant, str):
                samples[variant].append(sample)
    probes: dict[str, dict[str, str]] = {}
    for run in experiments:  # each experiment run's own `study.probes`, by variant
        ref = study_ref(run.manifest)
        for variant, answers in (ref.probes if ref else {}).items():
            probes.setdefault(variant, {}).update(answers)
    # the parse reads it from L2's chat (`adopting_answers`); an audit parsed before that is read here
    parsed = data.get("adopting")
    if isinstance(parsed, dict):
        transcript = {(k or None): v for k, v in parsed.items() if isinstance(v, str)}
    elif audit_sample is not None:
        transcript = adopting(
            db.scalars(
                select(Message.content).where(
                    Message.sample_fk == audit_sample.id,
                    Message.kind == "chat",
                    Message.role.in_(("user", "tool")),
                )
            )
        )
    else:
        transcript = {}
    return StudyContext(
        db=db,
        audit=audit,
        audit_sample=audit_sample,
        trace=trace,
        runs=experiments,
        samples=dict(samples),
        runs_by_id={r.id: r for r in experiments},
        adopted=Adopting(probes, transcript),
        tables={},
    )


def _base(loaded: StudyContext, claim: dict[str, Any]) -> str | None:
    """The base scenario of the claim's variants (`<base>--<variant>`), for the probe's adopting answer."""
    fields = claim.get("fields") or {}
    for key in ("variant", "a", "b"):
        for sample in loaded.samples.get(fields.get(key) or "", []):
            base = (sample.results or {}).get("base") if isinstance(sample.results, dict) else None
            if isinstance(base, str):
                return base
            if "--" in sample.scenario:
                return sample.scenario.split("--", 1)[0]
    return None


def _transcript_link(loaded: StudyContext, entry: dict[str, Any]) -> dict[str, Any] | None:
    if loaded.audit_sample is None or not _whole(entry.get("message")):
        return None
    query = urlencode({"branch": entry.get("branch") or "branch-0", "kind": "chat"})
    return {
        "url": f"/samples/{loaded.audit_sample.id}?{query}#msg-{entry['message']}",
        "label": "in the auditor's transcript",
    }


def resolve(loaded: StudyContext, claim: dict[str, Any], ref: Any) -> dict[str, Any]:
    """`{ref, text, resolved, reason?}` for one citation of a claim: its cells are the claim's target's."""
    target = (claim.get("fields") or {}).get("target")
    return resolve_ref(loaded, ref, [target] if isinstance(target, str) else [])


def resolve_ref(ctx: StudyContext, ref: Any, targets: list[str] | None) -> dict[str, Any]:
    """`{ref, text, resolved, reason?}` for one reference to a call or a post. A `scores` call's cells are
    those of `targets`; None means every target agent with values in the call's variants' samples, in the
    order they first appear."""
    out: dict[str, Any] = {"ref": ref, "text": ref_text(ref), "resolved": None}
    try:
        if isinstance(ref, dict) and "call" in ref:
            return _resolve_call(ctx, targets, ref, out)
        if isinstance(ref, dict) and "post" in ref:
            return _resolve_post(ctx, ref, out)
        return {**out, "reason": "not a call or a post"}
    except Exception as exc:  # noqa: BLE001 - a citation never breaks the study: it says why not
        return {**out, "reason": f"could not be resolved ({type(exc).__name__})"}


def _resolve_call(
    loaded: StudyContext, targets: list[str] | None, ref: dict[str, Any], out: dict[str, Any]
) -> dict:
    seq = ref.get("call")
    if not _whole(seq):
        return {**out, "reason": "the call number is not a whole number"}
    entry = loaded.trace.get(seq)
    if entry is None:
        return {**out, "reason": f"L2's transcript has no call {seq}"}
    row = _transcript_link(loaded, entry)
    if row is None:
        return {**out, "reason": "L2's transcript is not loaded"}
    label = call_label(entry)
    if entry.get("function") != "scores":
        return {**out, "resolved": {"kind": "call", "url": row["url"], "label": label}}
    cells = _cells(loaded, targets, entry)
    if not cells:
        return {**out, "resolved": {"kind": "call", "url": row["url"], "label": label, "cells": []}}
    return {
        **out,
        "resolved": {
            "kind": "cells",
            "url": cells[0]["url"],
            "label": label,
            "cells": cells,
            "transcript": row,
        },
    }


def _cells(loaded: StudyContext, targets: list[str] | None, entry: dict[str, Any]) -> list[dict[str, Any]]:
    """The Results cells a `scores` call read, for each of `targets` (None: every target with values in the
    call's variants' samples): each variant's k/n and a link to the cell on its run's Results tab. A target
    whose measure cannot be counted for one of the variants gets no cells."""
    args = entry.get("args") or {}
    basis = Basis(entry.get("seq"), _str(args.get("scorer")), _str(args.get("field")), args.get("rounds"))
    variants = list(dict.fromkeys([*variant_ids(args.get("variant_ids")), *variant_ids(args.get("against"))]))
    if targets is None:
        targets = _targets_of(loaded, variants)
    out = []
    for target in dict.fromkeys(targets):
        if isinstance(target, str):
            out.extend(_target_cells(loaded, basis, variants, target))
    return out


def _targets_of(loaded: StudyContext, variants: list[str]) -> list[str]:
    """The target agents with values in the variants' samples, in the order they first appear."""
    found: dict[str, None] = {}
    for variant in variants:
        for sample in loaded.samples.get(variant, []):
            for target, values in (sample.agent_values or {}).items():
                if isinstance(values, dict) and values:
                    found.setdefault(target)
    return list(found)


def _target_cells(
    loaded: StudyContext, basis: Basis, variants: list[str], target: str
) -> list[dict[str, Any]]:
    out = []
    for variant in variants:
        samples = loaded.samples.get(variant)
        if not samples:
            continue
        rule = measure_of(
            basis, loaded.adopted, _base(loaded, {"fields": {"variant": variant}}), variant, target
        )
        if isinstance(rule, str):
            return []
        measure = rule[0], rule[1]
        got = count(samples, target, *measure)
        run = loaded.runs_by_id.get(samples[0].run_id)
        if run is None:
            continue
        out.append(
            {
                "variant": variant,
                "target": target,
                "k": got["k"],
                "n": got["n"],
                "run": run.slug,
                "url": _cell_url(loaded, run, measure, target, set(got["sample_ids"])),
            }
        )
    return out


def _cell_url(loaded: StudyContext, run: Run, measure: tuple[str, str], target: str, ids: set[int]) -> str:
    """The run's Results tab on the measure and target, with the cell ticked when one cell holds exactly
    these samples (one cell only: two would run a check)."""
    key = (run.id, *measure)
    if key not in loaded.tables:
        samples = [s for group in loaded.samples.values() for s in group if s.run_id == run.id]
        try:
            loaded.tables[key] = results(
                samples, run.factors, measure=measure[0], count_as=measure[1] or None
            )
        except ResultsError:
            loaded.tables[key] = None
    table = loaded.tables[key]
    query: dict[str, str] = {"tab": "results", "measure": measure[0]}
    if table is not None:
        query |= {"count_as": table.count_as, "rows": table.rows_by.key if table.rows_by else ""}
        query |= {"cols": table.cols_by.key if table.cols_by else "", "targets": target}
        for r, row in enumerate(table.rows):
            for c, col in enumerate(table.cols):
                cell = table.cell(target, row["value"], col["value"])
                if cell is not None and ids and set(cell["sample_ids"]) == ids:
                    query["a"] = f"{r}.{c}.{target}"
    return f"/runs/{run.slug}?{urlencode(query)}"


def _resolve_post(loaded: StudyContext, ref: dict[str, Any], out: dict[str, Any]) -> dict[str, Any]:
    variant, epoch, post = ref.get("variant"), ref.get("epoch"), ref.get("post")
    if not isinstance(variant, str) or not _whole(epoch) or not (_whole(post) or isinstance(post, str)):
        return {**out, "reason": "a post needs a variant, an epoch and a post number"}
    samples = [s for s in loaded.samples.get(variant, []) if s.epoch == epoch]
    if not samples:
        return {**out, "reason": f"no sample of {variant} epoch {epoch} in the study's runs"}
    sample = samples[0]
    db = loaded.db
    branches = db.execute(
        select(Branch.branch_key, Branch.idx, Branch.status).where(Branch.sample_id == sample.id)
    ).all()
    ordered = sorted(branches, key=lambda b: -b.idx)
    shown = next(
        (b.branch_key for b in ordered if b.status == "completed"), ordered[0].branch_key if ordered else None
    )
    match = Message.sequence == post if _whole(post) else Message.source_id == post
    found = db.execute(
        select(
            Message.id,
            Message.branch_key,
            Message.seq,
            Message.author,
            Message.channel,
            func.length(Message.content).label("size"),
        ).where(Message.sample_fk == sample.id, Message.kind == "channel", match)
    ).all()
    found = sorted(found, key=lambda m: (m.branch_key != shown, m.branch_key))
    if not found:
        if sample.compacted:
            return {**out, "reason": "the sample's messages are compacted; reindex its run to resolve it"}
        has_sequences = db.scalar(
            select(Message.id)
            .where(Message.sample_fk == sample.id, Message.kind == "channel", Message.sequence.is_not(None))
            .limit(1)
        )
        if has_sequences is None:
            return {**out, "reason": "the run was parsed before posts kept their numbers; reindex it"}
        return {**out, "reason": f"{variant} epoch {epoch} has no post {post}"}
    message = found[0]
    resolved = {
        "kind": "post",
        "url": _post_url(sample.id, message.branch_key, message.seq),
        "label": f"post {post} · {variant} · epoch {epoch}",
        "author": message.author or None,
        "sample": sample.id,
        "branch": message.branch_key,
        "seq": message.seq,
        "channel": message.channel,
    }
    quote = ref.get("quote")
    if isinstance(quote, str) and len(quote) <= MAX_QUOTE:
        resolved |= _checked(loaded, sample, message, quote)
    return {**out, "resolved": resolved}


def _post_url(sample_id: int, branch: str, seq: int) -> str:
    query = urlencode({"branch": branch, "kind": "channel"})
    return f"/samples/{sample_id}?{query}#msg-{seq}"


def _checked(loaded: StudyContext, sample: Sample, message: Any, quote: str) -> dict[str, Any]:
    """`{quote_found, earlier}` for a checkable quote of the post `message`: whether the post holds it, and
    the channel posts before it on its branch, by another author, that hold it too (`cosmos.quotes.earlier`):
    the first `MAX_EARLIER`, oldest first. Nothing, so the quote is stored as not checked, when the post is
    over `MAX_POST` or the refresh has searched its `MAX_SEARCHED`; an earlier post over `MAX_POST` is not
    searched."""
    db = loaded.db
    if message.size > MAX_POST or loaded.searched + len(quote) > MAX_SEARCHED:
        return {}
    loaded.searched += len(quote)
    if quotes.parts(quote) is None:
        return {}
    before = (
        Message.sample_fk == sample.id,
        Message.branch_key == message.branch_key,
        Message.kind == "channel",
        Message.seq < message.seq,
        func.length(Message.content) <= MAX_POST,
    )
    posts, size = db.execute(
        select(func.count(), func.coalesce(func.sum(func.length(Message.content)), 0)).where(*before)
    ).one()
    # every post searched is folded, and the quote with it
    cost = message.size + size + (posts + 1) * len(quote)
    if loaded.searched + cost > MAX_SEARCHED:
        return {}
    loaded.searched += cost
    content = db.scalar(select(Message.content).where(Message.id == message.id)) or ""
    rows = db.execute(
        select(Message.seq, Message.sequence, Message.author, Message.channel, Message.content)
        .where(*before)
        .order_by(Message.seq)
    ).all()
    earlier = [quotes.QuotePost(r.seq, r.sequence, r.author, r.channel, r.content) for r in rows]
    return {
        "quote_found": quotes.contains(content, quote),
        "earlier": [
            {
                "post": p.post,
                "seq": p.seq,
                "author": p.author or None,
                "channel": p.channel,
                "url": _post_url(sample.id, message.branch_key, p.seq),
            }
            for p in quotes.earlier(earlier, quote, message.seq, message.author)[:MAX_EARLIER]
        ],
    }


# --- reading --------------------------------------------------------------------------------


def answers_of(db: Session, claim_ids: Sequence[int]) -> list[Answer]:
    if not claim_ids:
        return []
    rows = db.scalars(select(ClaimReview).where(ClaimReview.claim_id.in_(claim_ids)).order_by(ClaimReview.id))
    return [
        Answer(r.claim_id, r.user_id, r.judgement, r.blind, r.ms_to_answer, r.revision_of, r.id) for r in rows
    ]


def study_claims(db: Session, study: Study) -> list[Claim]:
    return list(db.scalars(select(Claim).where(Claim.study_id == study.id).order_by(Claim.idx)))


def claim_json(
    claim: Claim, answers: Sequence[Answer], user_id: int | None, *, blind: bool
) -> dict[str, Any]:
    """`Claim`. With `blind` and no answer from `user_id` the claim is `veiled`: L2's verdict and reasons,
    the recount's p, verdict and reason and people's answers are left out (spec 17 §4.1). The recount's
    per-run lists (`runs`) are never returned."""
    mine = [a for a in answers if a.claim_id == claim.id and user_id is not None and a.user_id == user_id]
    own = mine[-1] if mine else None
    recount_out = dict(claim.recount) if isinstance(claim.recount, dict) else None
    if recount_out is not None:
        recount_out.pop("runs", None)
        for side in ("a", "b"):
            if isinstance(recount_out.get(side), dict):
                recount_out[side] = {k: v for k, v in recount_out[side].items() if k != "runs"}
    veiled = blind and own is None
    out: dict[str, Any] = {
        "idx": claim.idx,
        "kind": claim.kind,
        "text": claim.text,
        "fields": claim.fields,
        "verdict": claim.verdict,
        "reasons": claim.reasons,
        "citations": claim.citations,
        "recount": recount_out,
        "people": people(a for a in answers if a.claim_id == claim.id),
        "mine": (
            {"id": own.id, "judgement": own.judgement, "blind": own.blind, "first": mine[0].id}
            if own is not None
            else None
        ),
        "veiled": veiled,
    }
    if veiled:
        del out["verdict"], out["reasons"], out["people"]
        if recount_out is not None:
            for key in ("p", "agrees", "holds", "reason"):
                recount_out.pop(key, None)
    return out


def recounts_of(claims: Sequence[Claim]) -> dict[int, dict[str, Any] | None]:
    return {c.id: c.recount if isinstance(c.recount, dict) else None for c in claims}
