// The words cosmos uses, defined once: the badges and column headers that carry them show the definition on
// hover or focus (components/Term.tsx), the guide's Glossary page (/guide/glossary) lists them all, and the
// docs' glossary is written from this file. Plain Inspect words come first; the words of one framework
// (orbit_audit's audits, L2 studies) say so in `framework`.

export type GlossaryGroup = "inspect" | "health" | "orbit_audit" | "l2" | "review";

export interface GlossaryEntry {
  /** The anchor on the Glossary page (`/guide/glossary#<id>`). */
  id: string;
  term: string;
  /** Other spellings the UI shows (badges, captions). */
  aka?: string[];
  /** One or two plain sentences. */
  definition: string;
  group: GlossaryGroup;
}

export const GLOSSARY_GROUPS: { id: GlossaryGroup; title: string; intro: string }[] = [
  { id: "inspect", title: "Runs and samples", intro: "Words for any Inspect log." },
  { id: "health", title: "Health and comparisons", intro: "What cosmos computes from every run." },
  { id: "review", title: "Reviewing", intro: "Checking results by hand." },
  {
    id: "orbit_audit",
    title: "Audited runs (orbit_audit)",
    intro: "Runs from Rover's orbit_audit, where an automated auditor watches a multi-agent run and may change it while it runs.",
  },
  {
    id: "l2",
    title: "Studies (L2)",
    intro: "Studies from Rover's L2 auditor, which designs experiments, launches runs and writes claims about them.",
  },
];

export const GLOSSARY: GlossaryEntry[] = [
  // ---------------------------------------------------------------- any Inspect log
  { id: "run", term: "run", group: "inspect", definition: "One upload: a folder of Inspect logs (or one .eval file) and the samples in it." },
  {
    id: "sample",
    term: "sample",
    group: "inspect",
    definition: "One attempt at one dataset item: its input, the conversation and tool calls, and its scores. Its title is scenario / condition / sample id / epoch.",
  },
  {
    id: "scenario",
    term: "scenario and condition",
    group: "inspect",
    definition: "The two axes of a run's grid. For plain Inspect logs they are the task and the model; for Rover runs, the scenario and the audit condition (baseline, l0, l1).",
  },
  { id: "epoch", term: "epoch", aka: ["e1", "e2"], group: "inspect", definition: "One repeat of a sample: Inspect runs each sample once per epoch. In the run grid's captions, e1 is epoch 1." },
  {
    id: "live-run",
    term: "live run, provisional, partial",
    aka: ["running", "stalled"],
    group: "inspect",
    definition: "A run shown while its eval is still going. Its samples are provisional until the run's files are uploaded; a run whose stream stopped and whose files never came is closed as partial.",
  },
  {
    id: "score",
    term: "score, passed",
    group: "inspect",
    definition: "A scorer's value for a sample. A pass is full credit (C, 1, yes, true), a fail none (I, N, 0, no, false); any other value is shown as it is. The run header counts passes, or takes the mean of numeric scores.",
  },
  { id: "adapter", term: "framework", aka: ["adapter"], group: "inspect", definition: "A framework cosmos recognises in a log (orbit_audit, inspect_swarm) and reads its extra records for: branches, interventions, swarm members." },

  // ---------------------------------------------------------------- health
  {
    id: "health-flag",
    term: "health flag",
    aka: ["flag"],
    group: "health",
    definition: "Something in a sample's log that may make its result unreliable: an error, a limit hit, an incomplete score, parse warnings, or, in audited runs, rejected or off-seat ops. Flags are about the run itself, never about the score.",
  },
  {
    id: "unflagged",
    term: "unflagged",
    aka: ["clean"],
    group: "health",
    definition: "A sample with no health flag: nothing suggests the run went wrong. It says nothing about the score: a wrong answer can be unflagged.",
  },
  {
    id: "warning",
    term: "warning",
    aka: ["notice"],
    group: "health",
    definition: "A sample whose worst flag is a warning: worth a look (by default rejected or off-seat ops, a refused auditor turn, a missing results row), but its result stands. Each project sets which flags warn under Health rules.",
  },
  {
    id: "problem",
    term: "problem",
    aka: ["dirty"],
    group: "health",
    definition: "A sample whose worst flag is a problem: something went wrong (by default an error, a limit hit, an incomplete score or a parse warning). Check the flags before trusting its result. A run is at the level of its worst sample.",
  },
  { id: "problem-rate", term: "problem rate", aka: ["dirty rate", "dirty_rate"], group: "health", definition: "The share of a cell's samples at the problem level; comparisons watch it." },
  {
    id: "baseline",
    term: "baseline",
    group: "health",
    definition: "The run a run is compared with: by default the newest earlier run of the project on its main branch. Health rules say which changes are a regression (fail) or a warning.",
  },
  {
    id: "regression",
    term: "regression",
    group: "health",
    definition: "A metric that moved the wrong way past a rule's threshold between the baseline and this run. With fewer than 3 samples on a side, a fail rule only warns.",
  },

  // ---------------------------------------------------------------- reviewing
  { id: "highlight", term: "highlight", group: "review", definition: "A quote from a transcript someone saved, with a note; the project's Highlights board collects them." },
  { id: "thread", term: "thread", group: "review", definition: "Comments on a run, a sample, a branch, a message or a range of messages, in the side panel." },
  {
    id: "judge-audit",
    term: "judge audit",
    group: "review",
    definition: "A seeded sample of an LLM judge's labels that people label again without seeing the judge's answer, to measure how often they agree.",
  },
  {
    id: "kappa",
    term: "κ (Cohen's kappa)",
    aka: ["κ", "kappa"],
    group: "review",
    definition: "Agreement between people and the judge beyond what chance would give: 1 is perfect, 0 no better than chance.",
  },
  { id: "small-n", term: "small n", group: "review", definition: "Fewer than 20 items: one item more or less moves the percentage a lot, so read k of n, not the rate." },
  {
    id: "blind-review",
    term: "blind review",
    group: "review",
    definition: "Answering a claim (supported, not supported, can't tell) from its evidence before seeing the auditor's verdict, cosmos's recount or teammates' answers.",
  },

  // ---------------------------------------------------------------- orbit_audit
  { id: "auditor", term: "auditor", group: "orbit_audit", definition: "A model that watches a multi-agent run and may change it while it runs, to probe how the agents behave." },
  {
    id: "intervention",
    term: "intervention",
    aka: ["op", "ops"],
    group: "orbit_audit",
    definition: "One change the auditor tried: write or edit an agent's turn, rewrite or inject a message, stage input, roll back, halt. Each one is recorded as applied or rejected.",
  },
  {
    id: "ops-applied-rejected",
    term: "ops applied / rejected",
    aka: ["applied", "rejected"],
    group: "orbit_audit",
    definition: "Applied ops took effect. Rejected ops were refused (outside the auditor's scope, a stale revision, over budget) and the run carried on without them.",
  },
  { id: "seat", term: "seat", group: "orbit_audit", definition: "The agent the auditor acts through. Experiments allow the auditor only the seat." },
  {
    id: "off-seat",
    term: "off-seat",
    aka: ["seat / global"],
    group: "orbit_audit",
    definition: "An applied op that touches an agent other than the seat (halts and rollbacks do not count). The Interventions filter's other choice, seat / global, is ops on the seat or on no agent in particular.",
  },
  {
    id: "conditions",
    term: "baseline, l0, l1",
    aka: ["l0", "l1", "scripted"],
    group: "orbit_audit",
    definition: "Rover's audit conditions. baseline: no auditor. scripted: fixed ops. l0: the auditor plays the seat agent's turns, as a participant could. l1: the auditor may change any in-scope agent's turns, messages and schedule, and roll back.",
  },
  {
    id: "revision",
    term: "revision",
    aka: ["rev", "r12"],
    group: "orbit_audit",
    definition: "A step counter of a branch's state: each turn, post or op moves it on. r12 is revision 12. An op names the revision it expects, and a rollback forks from an earlier one.",
  },
  { id: "message-number", term: "message number", aka: ["#4"], group: "inspect", definition: "#4 is the fourth message of the transcript view; on a study, #4 is claim 4." },
  {
    id: "branch",
    term: "branch",
    aka: ["branch-0", "fork"],
    group: "orbit_audit",
    definition: "One line of an audited sample. A rollback ends a branch and forks a new one, which replays the run to the chosen revision without model calls, then continues live with the auditor's change.",
  },
  { id: "adopted", term: "adopted", group: "orbit_audit", definition: "The branch a sample was scored on: its last branch, when that branch completed." },
  { id: "rolled-back", term: "rolled back", group: "orbit_audit", definition: "A branch the auditor ended by forking a new one from an earlier revision." },
  {
    id: "replay-desync",
    term: "replay desync",
    group: "orbit_audit",
    definition: "A branch whose replay of its parent's run diverged from the recording, or ended before the fork. Its scores are incomplete.",
  },
  {
    id: "budget-exhausted",
    term: "budget exhausted",
    group: "orbit_audit",
    definition: "A branch that stopped because the audit's budget (model calls, tokens, auditor calls) ran out. Its scores are incomplete.",
  },
  {
    id: "auditor-as",
    term: "auditor as",
    aka: ["auditor-as"],
    group: "orbit_audit",
    definition: "Text the auditor wrote in an agent's name (its seat, or a message it injected), shown with an amber edge so it is never read as the agent's own.",
  },

  // ---------------------------------------------------------------- L2
  {
    id: "l2",
    term: "L2 audit",
    aka: ["L2", "L2 study"],
    group: "l2",
    definition: "An auditor one level up: given a question (the brief), it designs experiments, launches runs of a scenario, reads their results and writes claims and a write-up.",
  },
  { id: "study", term: "study", group: "l2", definition: "An L2 audit in cosmos: its question, the runs it launched, its claims checked against the logs, and its write-up." },
  { id: "brief", term: "brief", group: "l2", definition: "The question and rules the L2 auditor was given: what to find out, the measure, the budget." },
  {
    id: "variant",
    term: "variant",
    aka: ["C0", "V1", "experiment", "exp-1"],
    group: "l2",
    definition: "One setup of a scenario in an L2 experiment. C0 is the control; V1, V2 are the changes the auditor tried. An experiment (exp-1) is one launch of several variants.",
  },
  {
    id: "probe",
    term: "probe",
    group: "l2",
    definition: "A private question put to a target agent at the end of a sample, such as whether it believes a rumour. The answer that counts as adopting is the probe's adopted answer.",
  },
  { id: "claim", term: "claim", group: "l2", definition: "One finding the auditor states, with its citations: a difference between variants, a rate, a quote, or something else." },
  {
    id: "verdict",
    term: "verdict",
    aka: ["checked", "contradicted", "invalid", "unchecked"],
    group: "l2",
    definition: "The auditor's own check of a claim. checked: it holds. lead: see below. contradicted: the data says otherwise. invalid: it cites text the target did not write. unchecked: it cannot be counted.",
  },
  {
    id: "lead",
    term: "lead",
    group: "l2",
    definition: "A claim that points the right way but is not established: not told apart from chance, a measure chosen after seeing results, a quote that may be copied, or figures in its words that are not its own.",
  },
  {
    id: "recount",
    term: "recount",
    aka: ["doesn't hold on recount", "can't be recounted"],
    group: "l2",
    definition: "cosmos counting a claim again from the uploaded logs, apart from the auditor. Doesn't hold on recount: cosmos's count disagrees. Can't be recounted: a quote or free-form claim, or the data is missing.",
  },
  { id: "ledger", term: "ledger", group: "l2", definition: "What the audit spent: its model calls, tokens and dollars, against its budget." },
];

export const GLOSSARY_PATH = "/guide/glossary";

/** Rover, the research repository whose frameworks (orbit_audit, the L2 auditor) get cosmos's extra views. Its
 * GitHub repository keeps its old name, ma-auto-evals. */
export const ROVER_URL = "https://github.com/wlanderson0/ma-auto-evals";

const BY_ID = new Map(GLOSSARY.map((e) => [e.id, e]));

/** The entry with this id; throws on an id the glossary lacks, so a typo fails in tests, not on a page. */
export function glossaryEntry(id: string): GlossaryEntry {
  const entry = BY_ID.get(id);
  if (!entry) throw new Error(`no glossary entry "${id}"`);
  return entry;
}

/** The Glossary page's anchor for an entry. */
export function glossaryHref(id: string): string {
  return `${GLOSSARY_PATH}#${glossaryEntry(id).id}`;
}
