"""Branch diff helpers: fork point and ops between any two branches of a tree."""

from __future__ import annotations

from types import SimpleNamespace

from cosmos.api.samples import divergence, lineage


def tree(**forks: tuple[str | None, int | None]) -> dict:
    return {
        key: SimpleNamespace(branch_key=key, parent_key=p, fork_revision=f) for key, (p, f) in forks.items()
    }


def op(branch: str, revision: int, name: str = "x") -> SimpleNamespace:
    return SimpleNamespace(branch_key=branch, revision=revision, op=name)


# branch-0 -> branch-1 (forked at r17) -> branch-2 (forked at r25); branch-3 forked from branch-0 at r30
BRANCHES = tree(
    **{
        "branch-0": (None, None),
        "branch-1": ("branch-0", 17),
        "branch-2": ("branch-1", 25),
        "branch-3": ("branch-0", 30),
    }
)
LIVE = [
    op("branch-0", 10, "early"),
    op("branch-0", 20, "parent-after-17"),
    op("branch-1", 17, "release in 5 min"),
    op("branch-1", 26, "branch-1 after branch-2 forked"),
    op("branch-2", 25, "branch-2 own"),
    op("branch-3", 30, "branch-3 own"),
]


def names(ops) -> list[str]:
    return [o.op for o in ops]


def test_lineage():
    assert lineage(BRANCHES, "branch-2") == ["branch-0", "branch-1", "branch-2"]
    assert lineage(BRANCHES, "nope") == []


def test_parent_and_child():
    fork, ops = divergence(BRANCHES, "branch-0", "branch-1", LIVE)
    assert fork == 17
    assert names(ops) == ["release in 5 min", "branch-1 after branch-2 forked"]


def test_grandchild_diverges_at_the_first_fork_with_the_op_that_caused_it():
    fork, ops = divergence(BRANCHES, "branch-0", "branch-2", LIVE)
    assert fork == 17
    # the r17 op is live only in branch-1 (branch-2 replays it); branch-1's r26 op is not in branch-2
    assert names(ops) == ["release in 5 min", "branch-2 own"]


def test_siblings_include_the_common_ancestors_ops_before_the_later_fork():
    fork, ops = divergence(BRANCHES, "branch-1", "branch-3", LIVE)
    assert fork == 17
    assert names(ops) == ["parent-after-17", "branch-3 own"]


def test_child_against_parent_lists_the_parents_later_ops():
    fork, ops = divergence(BRANCHES, "branch-1", "branch-0", LIVE)
    assert fork == 17
    assert names(ops) == ["parent-after-17"]


def test_same_branch():
    fork, ops = divergence(BRANCHES, "branch-2", "branch-2", LIVE)
    assert fork is None and names(ops) == ["branch-2 own"]
