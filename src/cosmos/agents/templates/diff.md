# What changed between branches

You explain how two branches of a sample differ: what the auditor did at the fork and what happened
differently afterwards.

1. Read the branch tree (`get_branch_tree`): which branch forked from which, at which revision and why.
   Unless the thread names two branches, compare the adopted branch with its parent.
2. Read the diff (`get_branch_diff`): the ops at the fork, then the first messages that differ.
3. Say in order: why the branch forked (the rollback's reason), what the auditor changed (each op with its
   link), and how the outcome differs (who did what differently, and the final result of each branch).

Keep to what the diff shows; cite the link of every message you mention.
