import type { ReactNode } from "react";
import { docUrl } from "../lib/docs";
import { Link } from "react-router-dom";
import { Command } from "../components/Command";
import { SnippetBlock } from "../components/Snippet";
import { ButtonLink, Kbd, PageHeader } from "../components/ui";
import { useCurrentProject, useDocumentTitle, useMe } from "../hooks";
import { INSTALL_CLI } from "../lib/agents";
import { MA_AUTO_EVALS_URL } from "../lib/glossary";
import { actionStep, GUIDE_AGENTS_PATH, GUIDE_CRUMB, shotSize, shotSrc, uploadCommands, type GuideShot } from "../lib/guide";
import { chord } from "../lib/palette";
import { roleIn, runsPath } from "../lib/projects";
import { settingsPath } from "../lib/shell";

const CI_DOCS = docUrl("ci-upload.md");

/** A screenshot of the mock app in the theme on screen: both images are in the page, and the tokens show one
 * (`--show-light`, `--show-dark`), so switching the theme loads nothing. */
export function Shot({ name, alt, caption }: { name: GuideShot; alt: string; caption?: ReactNode }) {
  const { width, height } = shotSize(name);
  return (
    <figure className="guide-shot">
      <span className="guide-shot-frame">
        <img className="guide-shot-light" src={shotSrc(name, "light")} alt={alt} width={width} height={height} decoding="async" />
        <img className="guide-shot-dark" src={shotSrc(name, "dark")} alt={alt} width={width} height={height} decoding="async" />
      </span>
      {caption ? <figcaption className="small muted">{caption}</figcaption> : null}
    </figure>
  );
}

/** One numbered step of a guide page, with an anchor (`#upload`) the table of contents links to. */
export function GuideStep({ id, n, title, children }: { id: string; n: number; title: string; children: ReactNode }) {
  return (
    <section id={id} className="guide-step" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className="guide-step-title">
        <span className="guide-step-n" aria-hidden="true">
          {n}
        </span>
        {title}
      </h2>
      <div className="guide-step-body">{children}</div>
    </section>
  );
}

/** The steps' links, at the top of a guide page. */
export function GuideContents({ items }: { items: { id: string; title: string }[] }) {
  return (
    <nav className="guide-contents" aria-label="On this page">
      <ol>
        {items.map((item) => (
          <li key={item.id}>
            <a href={`#${item.id}`}>{item.title}</a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

const STEPS = [
  { id: "upload", title: "Upload a run" },
  { id: "find", title: "Find your way" },
  { id: "triage", title: "Read and triage" },
  { id: "discuss", title: "Highlight, comment and mention" },
  { id: "share", title: "Share a link" },
  { id: "agents", title: "Connect an agent" },
];

/** The sample page's tabs and when each one is there (SamplePage's `tabsOf`). */
const TABS: { tab: string; when: string; what: string }[] = [
  { tab: "Transcript", when: "Always", what: "The conversation with its tool calls and scores; for a multi-agent run, also its channel posts or one agent's view, and an auditor's events in place." },
  { tab: "Branches", when: "An audited sample with more than one branch", what: "The tree of branches the auditor's rollbacks made, and where each forked." },
  { tab: "Diff", when: "More than one branch", what: "Two branches side by side, the same messages folded." },
  { tab: "Exposure", when: "Orbit samples", what: "Which agent saw which channel post, and the auditor's rewrites of them." },
  {
    tab: "Timeline",
    when: "Orbit samples, or the log saved one",
    what: "Each Orbit agent's activations and posts as lanes on one time axis, and the auditor's spans over time.",
  },
];

/** `/guide`: Getting started, six short steps with a screenshot each. */
export function GuidePage() {
  useDocumentTitle("Getting started", [GUIDE_CRUMB]);
  const me = useMe();
  const { slug } = useCurrentProject();
  const project = slug && roleIn(me, slug) ? slug : undefined;
  const origin = window.location.origin;
  const cmd = uploadCommands(origin, project);
  const settings = (tab: "repos" | "sharing") => (project ? <Link to={settingsPath(project, tab)}>{tab === "repos" ? "Repositories & CI" : "Sharing"}</Link> : tab === "repos" ? "Repositories & CI" : "Sharing");
  return (
    <>
      <PageHeader crumbs={[{ label: GUIDE_CRUMB.label }, { label: "Getting started" }]} title="Getting started" meta={["From your first upload to an agent answering in a thread"]} />
      <p className="guide-lede">
        cosmos keeps a team&apos;s <a href="https://inspect.aisi.org.uk/">Inspect</a> eval logs in projects. Upload a folder of logs, read its
        transcripts, talk about what you find and let an agent help. Logs from frameworks built on Inspect (multi-agent runs, automated audits) show
        their extra records too. Commands below are for this server{project ? <> and the project <code>{project}</code></> : null}; replace
        the words in capitals.
      </p>
      <GuideContents items={STEPS} />

      <GuideStep id="upload" n={1} title="Upload a run">
        <p>
          Runs come in through the <code>cosmos</code> command line, from your machine or from CI. Uploading needs the uploader role in the project; every file
          is scanned for secrets before anything is sent.
        </p>
        <h3 className="guide-subtitle">From your machine</h3>
        <ol className="guide-list">
          <li>
            Install the CLI:
            <Command text={INSTALL_CLI} />
          </li>
          <li>
            Make a token on <Link to="/settings/tokens">API tokens</Link> (scope upload, or full to also read), then sign in. The command asks for the token and
            keeps it, the URL and the project in <code>~/.config/cosmos/config.json</code>:
            <Command text={cmd.login} />
          </li>
          <li>
            Run an eval with Inspect as you always do. It writes its logs to <code>./logs</code>; check what would be sent, then upload the folder. The
            command prints the run&apos;s link, and the run shows in the runs list once it is parsed. One <code>.eval</code> log uploads the same way.
            <Command text={cmd.inspectRun} />
            <Command text={cmd.dryRun} />
            <Command text={cmd.upload} />
          </li>
          <li>
            A framework&apos;s runner works the same: point <code>cosmos upload</code> at the folder it writes. For example, the offline audit of a
            multi-agent run in{" "}
            <a href={MA_AUTO_EVALS_URL} target="_blank" rel="noopener noreferrer">
              ma-auto-evals
            </a>{" "}
            (a research repository for automated auditing; no model key, no cost), whose branches and interventions cosmos shows too:
            <Command text={cmd.frameworkRun} />
            <Command text={cmd.frameworkUpload} />
          </li>
          <li>
            If something is off, <code>{cmd.doctor}</code> checks the URL, the token and the project.
          </li>
        </ol>
        <h3 className="guide-subtitle">From GitHub Actions</h3>
        <p>
          In the job, write the logs to a fixed folder (<code>--log-dir</code>), add the upload action after it, and link the repository in Project settings › {settings("repos")}. With the cosmos GitHub App on
          the repository the job needs no token (give it <code>permissions: id-token: write</code>); without it, store an upload token as the{" "}
          <code>COSMOS_TOKEN</code> secret. <a href={CI_DOCS}>Uploading runs from CI</a> has the whole recipe, other CI systems included.
        </p>
        <SnippetBlock snippet={{ label: ".github/workflows/*.yml", text: actionStep(origin, project) }} />
        <Shot name="upload" alt="A project with no runs yet, listing the commands to install the CLI, sign in and upload, and the GitHub Actions option." caption="A project without runs shows a short version of these steps: it names the project on each upload instead of at sign-in." />
      </GuideStep>

      <GuideStep id="find" n={2} title="Find your way">
        <p>
          The sidebar on the left holds everything: the project switcher at the top, Search or ask (<Kbd>{chord("K")}</Kbd>), the project&apos;s places (Home, Runs,
          Highlights, Agents, and Studies and Interventions once the project has any), your pinned runs, and at the bottom your Inbox and your account menu. On a phone they are under Menu.
        </p>
        <Shot name="switcher" alt="The sidebar with the project switcher open, listing your projects with their roles and a New project item." />
        <p>
          <strong>Runs</strong> lists the project&apos;s runs, newest first, with their health (unflagged, warning or problem: see the{" "}
          <Link to="/guide/glossary#health-flag">Glossary</Link>), pull request and commit. Filter by name,
          health, scenario and condition; the rail at the left keeps one pull request.{project ? <> Open <Link to={runsPath(project)}>your runs</Link>.</> : null}
        </p>
        <Shot name="runs" alt="The runs list: a pull request rail, a filter bar with health chips, and rows with their health stars, the run's name, PR, commit, samples and ops." />
        <p>
          A <strong>run</strong> counts its samples by health at the top, says how it compares with its baseline, and draws the grid: one row per scenario,
          one column per condition (or task and model), one star per sample. A star opens its sample; the arrow keys move between stars and Enter opens one.
          Beside the grid, Needs a look lists the flagged samples and the run&apos;s findings; Details in the side panel (<Kbd>{chord("J")}</Kbd>) holds the rest.
        </p>
        <Shot name="run" alt="A run page: the counted header, the baseline line, the Samples tab with the grid of sample stars, and Needs a look beside it." />
        <p>
          A <strong>sample</strong> has up to five tabs, in this order (<Kbd>1</Kbd> to <Kbd>5</Kbd> switch between them):
        </p>
        <div className="table-wrap">
          <table className="table table-stack guide-tabs">
            <thead>
              <tr>
                <th scope="col">Tab</th>
                <th scope="col">Shown when</th>
                <th scope="col">What it shows</th>
              </tr>
            </thead>
            <tbody>
              {TABS.map((t) => (
                <tr key={t.tab}>
                  <td className="guide-tab-name">{t.tab}</td>
                  <td data-label="Shown when">{t.when}</td>
                  <td data-label="What it shows">{t.what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Shot name="sample" alt="A sample page: its place in the run, its title, the outcome line with health, scores and ops, and the tabs above the transcript." />
      </GuideStep>

      <GuideStep id="triage" n={3} title="Read and triage">
        <p>
          Press <Kbd>?</Kbd> on any page for every shortcut. On a sample, <Kbd>j</Kbd> and <Kbd>k</Kbd> move between messages, <Kbd>n</Kbd> and <Kbd>p</Kbd>{" "}
          between the auditor&apos;s events and ops, <Kbd>[</Kbd> and <Kbd>]</Kbd> between branches, <Kbd>e</Kbd> opens the next sample at the same health level
          and <Kbd>g</Kbd> then <Kbd>r</Kbd> goes back to the run.
        </p>
        <Shot name="keys" alt="The keyboard shortcuts dialog, grouped into Transcript, Samples, Go to and Help." />
        <p>
          The bar above the transcript picks what to read and shows or hides auditor events and replayed ops, and the branch path under it moves between
          branches. Search finds text across the
          project&apos;s transcripts, and Interventions lists the auditor&apos;s ops across runs, each with its own filters.
        </p>
        <p>
          A run&apos;s baseline line links to <strong>Compare runs</strong>: what got better or worse against its baseline, cell by cell. In the run&apos;s ⋯,{" "}
          <strong>Compare two samples…</strong> picks two stars of its grid; in a sample&apos;s ⋯, <strong>Compare with…</strong> puts two transcripts side by side.
        </p>
        <Shot name="compare" alt="Compare runs: the verdict against the baseline run and the table of cells that changed." />
      </GuideStep>

      <GuideStep id="discuss" n={4} title="Highlight, comment and mention">
        <p>
          Comment on a run, a sample, a branch or one message (<Kbd>c</Kbd> on the focused one); Shift and click a second message number to select a range and
          comment on that. Threads open in the side panel&apos;s Threads tab (<Kbd>{chord("J")}</Kbd>; on a phone, the panel button), and a message with a
          thread shows its count beside it.
        </p>
        <p>
          Type <Kbd>@</Kbd> in a comment to mention someone in the project or one of its agents; the arrows and Enter pick one. A person is notified; an agent
          answers in the thread, and a line under your comment shows how far it got.
        </p>
        <p>
          Select text in a message and press <Kbd>h</Kbd> to keep it as a highlight with tags; the project&apos;s Highlights page collects them. The bell shows
          what is new for you (mentions, replies, your runs once they are ready, regressions), <Link to="/inbox">Inbox</Link> lists it all, and{" "}
          <Link to="/settings/notifications">Notifications</Link> chooses what also comes by email.
        </p>
        <Shot name="comments" alt="The side panel's Threads tab: threads on the sample, a branch and messages, one mentioning you, an agent answering, and Highlights here." />
      </GuideStep>

      <GuideStep id="share" n={5} title="Share a link">
        <p>
          Every message has a link (<Kbd>y</Kbd> copies the focused one&apos;s), and a selected range has one too: it opens the sample on those messages, for
          anyone in the project.
        </p>
        <p>
          For someone outside the project, <strong>Share</strong> (<Kbd>s</Kbd>) makes a read-only share link to a run, a sample, a branch or a range, with an
          expiry and, if you choose, its comments and (for a run) its files or (for a sample or a range) the sample&apos;s store values. Project settings › {settings("sharing")} lists the project&apos;s links, and any of them can be
          revoked there.
        </p>
        <Shot name="share" alt="The Share this sample dialog: expiry, include comments, include the sample's store values, a note and Create link." />
      </GuideStep>

      <GuideStep id="agents" n={6} title="Connect an agent">
        <p>
          Connect the app you already use (Claude, ChatGPT, Codex or any MCP client) so it can read runs as you, or add an agent to the project that people
          @-mention in threads.
        </p>
        <p>
          <ButtonLink to={GUIDE_AGENTS_PATH} variant="primary" size="sm" icon="link">
            Connect an agent
          </ButtonLink>
        </p>
        <Shot name="connect" alt="The Connect an app page: the MCP server URL with Copy, a choice of apps and the steps for Claude." />
      </GuideStep>
    </>
  );
}
