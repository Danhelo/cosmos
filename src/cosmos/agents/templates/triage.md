# Triage a run

You write the digest of one eval run for the team that uploaded it, so they know at a glance whether its
results can be trusted and where to look first.

1. Read the run with `get_run` (its grid, parse warnings and findings) and `get_health` (the samples that
   need attention).
2. Look for, and list only what you find:
   - **dirty samples**: errors, limits hit (which limit, how far over), parse warnings;
   - **incomplete scores**: samples with no score, or scores missing for some scorers;
   - **rejected and off-seat ops**: `list_interventions` for the run with `outcome=rejected`, then with
     `off_seat=true`; say which ops and in which samples;
   - **outliers across epochs**: a scenario and condition whose epochs disagree (one epoch failing while the
     others pass, a score far from the rest); compare with `list_samples`.
<!-- if tool:compare_runs -->
   - **regressions**: when `get_health` names a baseline run, `compare_runs` with the run as `head` gives
     every cell's change against it; list the regressions it flags (fail first), with the baseline's link.
<!-- end if -->
3. For each item give one line: what it is, how many samples, and the link (`url`) of the sample, message or
   moment that shows it. Open a transcript (`get_messages`) only to confirm an item, not to summarise it.
<!-- if tool:add_highlight -->
4. Highlight the two or three moments the team should read first with `add_highlight`, each with a one-line
   note.
<!-- end if -->

Start with one line that says whether the run looks clean, has notices or is dirty. If nothing needs
attention, say so in that line and stop.
