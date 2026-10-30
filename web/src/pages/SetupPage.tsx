import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router-dom";
import { api, type SetupGithubApp, type SetupState, type StorageCheck } from "../api";
import { Command } from "../components/Command";
import { Feedback, errorMessage, useAction } from "../components/Forms";
import { Brand, ThemeToggle } from "../components/Layout";
import { ErrorBox, Loading } from "../components/States";
import { PageHeader } from "../components/ui";
import { useAsync, useDocumentTitle } from "../hooks";
import { formatBytes, formatDate, timeAgo } from "../lib/format";
import { slugify, slugProblem } from "../lib/projects";
import { setupStepStates, type StepStatus } from "../lib/setup";
import { ADMIN_CRUMB } from "../lib/shell";

const MOCK = import.meta.env.VITE_MOCK === "1";
const OWNER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

const STATUS_LABEL: Record<StepStatus, string> = { done: "Done", todo: "To do", waiting: "Waiting", optional: "Optional" };

/** What GitHub's redirect back from the App manifest flow means (`?github_app=`). */
const APP_OUTCOME: Record<string, { ok: boolean; text: string }> = {
  created: {
    ok: true,
    text: "GitHub created the App and cosmos stored its keys. Install it on your repositories (GitHub then sends you to the page that links them to a project), then sign in with it.",
  },
  denied: { ok: false, text: "GitHub came back to a browser that may no longer run the setup. Enter the setup code again, or sign in as a site admin." },
  expired: {
    ok: false,
    text: "The App registration took more than an hour or started in another browser, so cosmos did not store it. If GitHub created an App, delete it in your GitHub developer settings and start again.",
  },
  failed: { ok: false, text: "GitHub did not hand over the new App's keys. Try again; the server log says what went wrong." },
};

function CheckIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Step({ n, title, status, children }: { n: number; title: string; status: StepStatus; children: ReactNode }) {
  return (
    <li className={`panel setup-step setup-step-${status}`} aria-labelledby={`setup-step-${n}`}>
      <div className="setup-step-head">
        <span className="setup-step-n" aria-hidden="true">
          {status === "done" ? <CheckIcon /> : n}
        </span>
        <h2 id={`setup-step-${n}`} className="setup-step-title">
          {title}
        </h2>
        <span className={`badge setup-badge setup-badge-${status}`}>{STATUS_LABEL[status]}</span>
      </div>
      <div className="setup-step-body">{children}</div>
    </li>
  );
}

function ClaimStep({ state, onState }: { state: SetupState; onState: (s: SetupState) => void }) {
  const [code, setCode] = useState("");
  const claim = useAction();
  if (state.user?.site_admin) {
    return (
      <p>
        You are the site admin, as <strong>{state.user.login}</strong>. More admins: <Command text="cosmos create-admin LOGIN" copy={false} />
      </p>
    );
  }
  if (state.can_setup) {
    return <p>Setup code accepted. Whoever signs in from this browser next becomes the site admin.</p>;
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!code.trim()) return;
    await claim.run(async () => onState(await api.claimSetup(code.trim())));
  };
  return (
    <>
      <p className="small muted form-intro">
        This server has no site admin yet. When it started, it printed a one-time setup code to its log. The code works once and
        expires after 24 hours.
      </p>
      <ul className="setup-commands small">
        <li>
          <span className="muted">Read the log</span>
          <Command text="docker compose logs web" />
        </li>
        <li>
          <span className="muted">Or print a new code</span>
          <Command text="docker compose exec web cosmos setup-code" />
        </li>
      </ul>
      <p className="small muted">
        Not on Docker? The code is in the output of <code>cosmos serve</code>, and <code>cosmos setup-code</code> prints a new one where the server
        runs.
      </p>
      <form className="inline-form setup-code-form" onSubmit={submit}>
        <label htmlFor="setup-code" className="sr-only">
          Setup code
        </label>
        <input
          id="setup-code"
          className="mono"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="XXXX-XXXX-XXXX-XXXX"
          autoComplete="one-time-code"
          spellCheck={false}
          maxLength={40}
          disabled={claim.busy}
          autoFocus
        />
        <button type="submit" className="btn btn-primary" disabled={claim.busy || !code.trim()}>
          {claim.busy ? "Checking…" : "Use the code"}
        </button>
      </form>
      <Feedback error={claim.error} />
    </>
  );
}

/** What is known of the server's GitHub App: its name, owner, id and when it was registered here. */
export function AppFacts({ app }: { app: SetupGithubApp }) {
  return (
    <dl className="request-facts setup-facts">
      {app.name ? (
        <div>
          <dt>App</dt>
          <dd>{app.name}</dd>
        </div>
      ) : null}
      {app.owner ? (
        <div>
          <dt>Owner</dt>
          <dd>{app.owner}</dd>
        </div>
      ) : null}
      {app.app_id ? (
        <div>
          <dt>App id</dt>
          <dd className="mono">{app.app_id}</dd>
        </div>
      ) : null}
      {app.created_at ? (
        <div>
          <dt>Registered</dt>
          <dd title={formatDate(app.created_at)}>{timeAgo(app.created_at)}</dd>
        </div>
      ) : null}
    </dl>
  );
}

function GithubAppStep({ state, onState }: { state: SetupState; onState: (s: SetupState) => void }) {
  const app = state.github_app!;
  const [params, setParams] = useSearchParams();
  const [owner, setOwner] = useState("");
  const [post, setPost] = useState<{ action: string; manifest: string }>();
  const formRef = useRef<HTMLFormElement>(null);
  const start = useAction();
  const forget = useAction();
  const outcome = APP_OUTCOME[params.get("github_app") ?? ""];

  useEffect(() => {
    if (post) formRef.current?.submit();
  }, [post]);

  const ownerProblem = owner && !OWNER_PATTERN.test(owner) ? "Not a GitHub organisation name." : null;
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (ownerProblem) return;
    await start.run(async () => {
      const started = await api.startGithubApp(owner.trim());
      if (MOCK) {
        // No GitHub in mock mode: the mock API registered the App already; show the way back.
        onState(await api.setup());
        setParams({ github_app: "created" });
        return;
      }
      setPost(started);
    });
  };
  const onForget = async () => {
    if (!window.confirm("Forget the GitHub App stored here? Sign-in with it stops until you register an App again. The App itself stays on GitHub.")) return;
    await forget.run(async () => onState(await api.forgetGithubApp()));
  };

  return (
    <>
      {outcome ? (
        <div className={outcome.ok ? "notice notice-ok" : "notice notice-warn"} role={outcome.ok ? "status" : "alert"}>
          {outcome.text}
        </div>
      ) : null}
      {app.source === "environment" ? (
        <p>
          Sign-in uses the GitHub app set by <code>COSMOS_GITHUB_CLIENT_ID</code> (or <code>COSMOS_GITHUB_APP_ID</code>). Environment variables always win
          over an App registered here.
        </p>
      ) : app.source === "setup" ? (
        <>
          <p>People sign in with this GitHub App, and CI uploads can use it instead of tokens once it is installed on a repository.</p>
          <p className="small muted">
            After an installation GitHub sends you to the <Link to="/github/setup">GitHub App setup page</Link>, which links the installed repositories to a
            project or starts a new one with them.
          </p>
          <AppFacts app={app} />
          <div className="form-actions">
            {app.install_url ? (
              <a className="btn btn-primary" href={app.install_url} rel="noreferrer">
                Install on repositories
              </a>
            ) : null}
            {app.html_url ? (
              <a className="btn" href={app.html_url} rel="noreferrer">
                App settings on GitHub
              </a>
            ) : null}
            <button type="button" className="btn btn-ghost btn-danger" onClick={onForget} disabled={forget.busy}>
              Forget this App
            </button>
            <Feedback error={forget.error} />
          </div>
        </>
      ) : (
        <>
          {app.unreadable ? (
            <div className="notice notice-warn" role="alert">
              An App is stored, but it was saved under another <code>COSMOS_SECRET_KEY</code> and cannot be read. Register a new one.
            </div>
          ) : null}
          <p className="small muted form-intro">
            cosmos signs people in with a GitHub App that this server owns. GitHub creates it from the manifest below in one step; the server then
            stores its keys encrypted with <code>COSMOS_SECRET_KEY</code>. Prefer environment variables? Create the App by hand from{" "}
            <code>deploy/github-app-manifest.json</code> and set the <code>COSMOS_GITHUB_*</code> variables instead.
          </p>
          <form className="form-grid" onSubmit={create} noValidate>
            <label className="form-row">
              <span className="form-label">Organisation (optional)</span>
              <input
                value={owner}
                onChange={(e) => setOwner(e.target.value.trim())}
                placeholder="your GitHub account"
                aria-invalid={ownerProblem ? true : undefined}
                aria-describedby="setup-owner-help"
                spellCheck={false}
                autoCapitalize="off"
              />
              <span id="setup-owner-help" className={ownerProblem ? "field-error" : "field-help"}>
                {ownerProblem ?? "Empty: the App belongs to the account you are signed in to on GitHub. An organisation needs you as its owner."}
              </span>
            </label>
            <div className="form-row setup-create">
              <button type="submit" className="btn btn-primary" disabled={start.busy || Boolean(post)}>
                {post ? "Opening GitHub…" : start.busy ? "Preparing…" : "Create the App on GitHub"}
              </button>
              <Feedback error={start.error} />
            </div>
          </form>
          <details className="setup-manifest">
            <summary>The manifest cosmos sends</summary>
            <pre className="code small">{JSON.stringify(state.manifest, null, 2)}</pre>
          </details>
          {post ? (
            <form ref={formRef} method="post" action={post.action} hidden>
              <input type="hidden" name="manifest" value={post.manifest} />
            </form>
          ) : null}
        </>
      )}
    </>
  );
}

function SignInStep({ state }: { state: SetupState }) {
  const [login, setLogin] = useState("");
  if (state.user) {
    return (
      <p>
        Signed in as <strong>{state.user.login}</strong>
        {state.user.site_admin ? ", the site admin." : "."}
      </p>
    );
  }
  if (!state.sign_in.github && !state.sign_in.dev) {
    return <p className="muted">Register the GitHub App first: sign-in uses it.</p>;
  }
  return (
    <>
      <p className="small muted form-intro">Sign in from this browser to become the site admin.</p>
      <div className="form-actions setup-sign-in">
        {state.sign_in.github ? (
          <a className="btn btn-primary" href="/auth/login?next=/setup">
            Sign in with GitHub
          </a>
        ) : null}
        {state.sign_in.dev ? (
          <form className="inline-form" method="get" action="/auth/dev-login">
            <input type="hidden" name="next" value="/setup" />
            <label htmlFor="setup-dev-login" className="sr-only">
              Login name
            </label>
            <input id="setup-dev-login" name="login" value={login} onChange={(e) => setLogin(e.target.value)} placeholder="login" pattern={"[A-Za-z0-9\\-]+"} required />
            <button type="submit" className="btn">
              Dev login
            </button>
          </form>
        ) : null}
      </div>
    </>
  );
}

function ProjectStep({ state, onCreated }: { state: SetupState; onCreated: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [replace, setReplace] = useState(true);
  const create = useAction();
  if (!state.projects) return <p className="muted">Sign in first: the site admin creates the first project.</p>;
  // The migration's empty project does not count as the first project; the form below offers to replace it.
  const placeholder = state.projects.find((p) => p.placeholder);
  if (state.projects.some((p) => !p.placeholder)) {
    return (
      <>
        <ul className="setup-projects">
          {state.projects.map((p) => (
            <li key={p.slug}>
              <Link to={`/p/${p.slug}`}>{p.name}</Link> <span className="mono small muted">{p.slug}</span>{" "}
              <span className="small muted">
                {p.runs} run{p.runs === 1 ? "" : "s"}
              </span>
            </li>
          ))}
        </ul>
        <p className="small muted">
          More from <Link to="/projects/new">New project</Link>. Upload to one with <Command text={`cosmos upload RUN_DIR --project ${state.projects[0]!.slug}`} copy={false} />
        </p>
      </>
    );
  }
  const effective = slugEdited ? slug : slugify(name);
  const problem = slugProblem(effective);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || problem) return;
    let created = false;
    const ok = await create.run(async () => {
      await api.createProject({ slug: effective, name: name.trim() });
      created = true;
      if (placeholder && replace) await api.deleteProject(placeholder.slug);
    });
    if (ok || created) onCreated();
  };
  return (
    <form onSubmit={submit} noValidate>
      <p className="small muted form-intro">Runs live in projects. Link repositories and invite people in the project's settings later.</p>
      {placeholder ? (
        <p className="small muted form-intro">
          When it created its database, cosmos made an empty project, <span className="mono">{placeholder.slug}</span>. Create your first project in
          its place, or keep it and give it a name in its <Link to={`/p/${placeholder.slug}/settings`}>settings</Link>.
        </p>
      ) : null}
      <fieldset className="form-grid" disabled={create.busy}>
        <label className="form-row">
          <span className="form-label">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Evals" />
        </label>
        <label className="form-row">
          <span className="form-label">URL</span>
          <span className="input-prefix">
            <span className="input-prefix-text mono" aria-hidden="true">
              /p/
            </span>
            <input
              className="mono"
              value={effective}
              onChange={(e) => {
                setSlugEdited(true);
                setSlug(e.target.value.toLowerCase());
              }}
              maxLength={39}
              aria-invalid={effective && problem ? true : undefined}
              placeholder="evals"
            />
          </span>
          {effective && problem ? <span className="field-error">{problem}</span> : null}
        </label>
        {placeholder ? (
          <label className="check form-row-wide setup-replace">
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
            Delete the empty project <span className="mono">{placeholder.slug}</span>
          </label>
        ) : null}
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={create.busy || !name.trim() || Boolean(problem)}>
          {create.busy ? "Creating…" : "Create project"}
        </button>
        <Feedback error={create.error} />
      </div>
    </form>
  );
}

function StorageStep({ state, check, onCheck }: { state: SetupState; check?: StorageCheck; onCheck: (c: StorageCheck) => void }) {
  const run = useAction();
  const storage = check ?? state.storage!;
  const disk = storage.disk;
  const tone = disk ? (disk.pct >= storage.refuse_pct ? "danger" : disk.pct >= storage.warn_pct ? "warn" : "ok") : "ok";
  return (
    <>
      <dl className="request-facts setup-facts">
        <div>
          <dt>Store</dt>
          <dd>{storage.backend === "s3" ? "S3-compatible bucket" : "Disk"}</dd>
        </div>
        <div>
          <dt>Location</dt>
          <dd className="mono">{storage.location}</dd>
        </div>
        {disk ? (
          <div>
            <dt>Disk</dt>
            <dd>
              {formatBytes(disk.free)} free of {formatBytes(disk.total)} ({disk.pct.toFixed(0)}% used)
              <div className="disk setup-disk">
                <div className="disk-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(disk.pct)} aria-label="Disk used">
                  <div className={`disk-fill disk-${tone}`} style={{ width: `${Math.min(100, disk.pct)}%` }} />
                  <div className="disk-mark" style={{ left: `${storage.warn_pct}%` }} title={`warn at ${storage.warn_pct}%`} />
                  <div className="disk-mark disk-mark-refuse" style={{ left: `${storage.refuse_pct}%` }} title={`uploads refused at ${storage.refuse_pct}%`} />
                </div>
              </div>
            </dd>
          </div>
        ) : null}
      </dl>
      <div className="form-actions">
        <button type="button" className="btn" disabled={run.busy} onClick={() => run.run(async () => onCheck(await api.checkStorage()))}>
          {run.busy ? "Checking…" : check ? "Check again" : "Check storage"}
        </button>
        {check ? (
          check.ok ? (
            <span className="ok-text small" role="status">
              Wrote, read back and deleted a test file {timeAgo(check.checked_at)}.
            </span>
          ) : (
            <span className="error-text" role="alert">
              The store failed: {check.detail}
            </span>
          )
        ) : (
          <span className="small muted">Writes, reads back and deletes a small test file.</span>
        )}
        <Feedback error={run.error} />
      </div>
    </>
  );
}

function ContactStep({ state, onState }: { state: SetupState; onState: (s: SetupState) => void }) {
  const [email, setEmail] = useState(state.contact_email ?? "");
  const save = useAction();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await save.run(async () => onState(await api.setContact(email.trim())), email.trim() ? "Saved." : "Removed.");
  };
  return (
    <form onSubmit={submit}>
      <p className="small muted form-intro">Shown to people who sign in but cannot open any project yet, so they know whom to ask. Leave it empty for none.</p>
      <div className="inline-form">
        <label htmlFor="setup-email" className="sr-only">
          Contact email
        </label>
        <input id="setup-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="evals-admins@example.org" maxLength={254} disabled={save.busy} />
        <button type="submit" className="btn" disabled={save.busy || email.trim() === (state.contact_email ?? "")}>
          Save
        </button>
        <Feedback error={save.error} done={save.done} />
      </div>
    </form>
  );
}

function Closed({ state }: { state: SetupState }) {
  return (
    <div className="panel setup-closed">
      <p>
        <strong>This server is set up.</strong>{" "}
        {state.user ? "Only site admins can change its setup." : "Site admins can change its setup after signing in."}
      </p>
      <div className="form-actions">
        {state.user ? (
          <Link to="/" className="btn btn-primary">
            Open cosmos
          </Link>
        ) : (
          <a className="btn btn-primary" href="/auth/login?next=/setup">
            Sign in
          </a>
        )}
      </div>
    </div>
  );
}

/**
 * The setup's steps as one checklist: on `/setup` before the server has a site admin (and for the browser that
 * entered the setup code), and on `/admin/server` once it has one. A signed-in site admin who opens `/setup`
 * then is sent there (`inAdmin` false), with the query (GitHub's `?github_app=` outcome).
 */
function SetupSteps({ inAdmin = false }: { inAdmin?: boolean }) {
  const location = useLocation();
  const loaded = useAsync(() => api.setup(), []);
  const [fresh, setFresh] = useState<SetupState>();
  const [check, setCheck] = useState<StorageCheck>();
  const state = fresh ?? loaded.data;
  const reload = () => api.setup().then(setFresh, (e: unknown) => window.alert(errorMessage(e)));

  if (loaded.error && !state) return <ErrorBox error={loaded.error} onRetry={loaded.reload} />;
  if (!state) return <Loading rows={8} />;
  if (!inAdmin && !state.open && state.user?.site_admin) return <Navigate to={`/admin/server${location.search}`} replace />;
  if (!state.can_setup && !state.open) return <Closed state={state} />;
  const steps = setupStepStates(state, check);
  return (
    <ol className="setup-steps">
      <Step n={1} title="Claim this server" status={steps.claim}>
        <ClaimStep state={state} onState={setFresh} />
      </Step>
      {state.can_setup ? (
        <>
          <Step n={2} title="GitHub App" status={steps.app}>
            <GithubAppStep state={state} onState={setFresh} />
          </Step>
          <Step n={3} title="Sign in" status={steps.signIn}>
            <SignInStep state={state} />
          </Step>
          <Step n={4} title="First project" status={steps.project}>
            <ProjectStep state={state} onCreated={reload} />
          </Step>
          <Step n={5} title="Storage" status={steps.storage}>
            <StorageStep state={state} check={check} onCheck={setCheck} />
          </Step>
          <Step n={6} title="Contact email" status={steps.contact}>
            <ContactStep state={state} onState={setFresh} />
          </Step>
        </>
      ) : null}
    </ol>
  );
}

/** `/setup`: the first-run setup, outside the signed-in app (it works before anyone can sign in), in the
 * focused shell: the mark and the theme around one column. */
export function SetupPage() {
  useDocumentTitle("Set up cosmos");
  return (
    <div className="app app-focused">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar topbar-focused">
        <Link to="/" className="brand" aria-label="cosmos home">
          <Brand />
        </Link>
        <span className="push" />
        <div className="topbar-end">
          <ThemeToggle />
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        <div className="page page-form-wide setup-page">
          <PageHeader title="Set up cosmos" meta={["First-run setup"]} />
          <SetupSteps />
        </div>
      </main>
    </div>
  );
}

/** `/admin/server`: the same steps for a site admin, inside the app; each can be changed here later. */
export function AdminServerPage() {
  useDocumentTitle("Server", [ADMIN_CRUMB]);
  // in the site admin shell, as wide as its other sections
  return (
    <>
      <PageHeader crumbs={[ADMIN_CRUMB, { label: "Server" }]} title="Server" meta={["Sign-in, the GitHub App, the first project, storage and the contact email, as the first-run setup left them"]} />
      <SetupSteps inAdmin />
    </>
  );
}
