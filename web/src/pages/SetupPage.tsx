import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router-dom";
import { api, type SetupGithubApp, type SetupState, type StorageCheck } from "../api";
import { Command } from "../components/Command";
import { Feedback, errorMessage, useAction } from "../components/Forms";
import { Brand, ThemeToggle } from "../components/Layout";
import { ErrorBox, Loading } from "../components/States";
import { Badge, Button, ButtonLink, buttonClass, Callout, Checkbox, DisclosureIcon, Field, Icon, Input, PageHeader, ToastProvider, useConfirm, useToast } from "../components/ui";
import { useAsync, useDocumentTitle } from "../hooks";
import { formatBytes, formatDate, timeAgo } from "../lib/format";
import { slugify, slugProblem } from "../lib/projects";
import { setupStepStates, type StepStatus } from "../lib/setup";
import { ADMIN_CRUMB } from "../lib/shell";
import { DiskBar } from "./AdminPage";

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

const STATUS_TONE: Record<StepStatus, "ok" | "info" | "neutral"> = { done: "ok", todo: "info", waiting: "neutral", optional: "neutral" };

function Step({ n, title, status, children }: { n: number; title: string; status: StepStatus; children: ReactNode }) {
  return (
    <li className={`panel setup-step setup-step-${status}`} aria-labelledby={`setup-step-${n}`}>
      <div className="setup-step-head">
        <span className="setup-step-n" aria-hidden="true">
          {status === "done" ? <Icon name="check" size={14} /> : n}
        </span>
        <h2 id={`setup-step-${n}`} className="setup-step-title">
          {title}
        </h2>
        <Badge tone={STATUS_TONE[status]} size="sm" className="setup-badge">
          {STATUS_LABEL[status]}
        </Badge>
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
      <p className="setup-intro">
        This server has no site admin yet. When it started, it printed a one-time setup code to its log. The code works once and expires after 24
        hours.
      </p>
      <ul className="setup-commands">
        <li>
          <span className="muted">Read the log</span>
          <Command text="docker compose logs web" />
        </li>
        <li>
          <span className="muted">Or print a new code</span>
          <Command text="docker compose exec web cosmos setup-code" />
        </li>
      </ul>
      <p className="setup-intro">
        Not on Docker? The code is in the output of <code>cosmos serve</code>, and <code>cosmos setup-code</code> prints a new one where the server runs.
      </p>
      <form className="inline-form setup-code-form" onSubmit={submit}>
        <label htmlFor="setup-code" className="sr-only">
          Setup code
        </label>
        <Input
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
        <Button type="submit" variant="primary" loading={claim.busy} disabled={!code.trim()}>
          {claim.busy ? "Checking…" : "Use the code"}
        </Button>
      </form>
      <Feedback error={claim.error} />
    </>
  );
}

/** What is known of the server's GitHub App: its name, owner, id and when it was registered here. Nothing
 * when none of them is (an App set by environment variables names only its client id). */
export function AppFacts({ app }: { app: SetupGithubApp }) {
  if (!app.name && !app.owner && !app.app_id && !app.created_at) return null;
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
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [post, setPost] = useState<{ action: string; manifest: string }>();
  const formRef = useRef<HTMLFormElement>(null);
  const start = useAction();
  const forget = useAction();
  const confirm = useConfirm();
  const toast = useToast();
  const outcome = APP_OUTCOME[params.get("github_app") ?? ""];

  useEffect(() => {
    if (post) formRef.current?.submit();
  }, [post]);

  const ownerProblem = owner && !OWNER_PATTERN.test(owner) ? "Not a GitHub organisation name." : null;
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (ownerProblem) return;
    await start.run(async () => {
      const started = await api.startGithubApp(owner.trim(), visibility === "public");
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
    const ok = await confirm({
      title: "Forget the GitHub App stored here?",
      body: "Sign-in with it stops until you register an App again. The App itself stays on GitHub.",
      confirmLabel: "Forget the App",
    });
    if (!ok) return;
    if (await forget.run(async () => onState(await api.forgetGithubApp()))) toast("GitHub App forgotten");
  };

  return (
    <>
      {outcome ? (
        <Callout tone={outcome.ok ? "ok" : "notice"} role={outcome.ok ? "status" : "alert"} className="setup-outcome">
          {outcome.text}
        </Callout>
      ) : null}
      {app.source === "environment" ? (
        <p>
          Sign-in uses the GitHub App set by <code>COSMOS_GITHUB_APP_ID</code> and the other <code>COSMOS_GITHUB_*</code> variables. Environment variables
          always win over an App registered here.
        </p>
      ) : app.source === "oauth" && app.stored ? (
        <>
          <p className="setup-done-line">
            <Icon name="circle-check" className="setup-done-icon" />
            <span>
              <strong>{app.name ?? "The GitHub App"}</strong> is registered here and waits to take over sign-in.
            </span>
          </p>
          <AppFacts app={app} />
          <p className="setup-intro">
            Sign-in still uses the OAuth app set by <code>COSMOS_GITHUB_CLIENT_ID</code> (with the <code>repo</code> scope). Remove{" "}
            <code>COSMOS_GITHUB_CLIENT_ID</code> and <code>COSMOS_GITHUB_CLIENT_SECRET</code> and restart the server: the App then signs people in, and you
            install it on your repositories from here.
          </p>
          <div className="form-actions">
            {app.html_url ? (
              <a className={buttonClass({ variant: "secondary" })} href={app.html_url} rel="noreferrer">
                App settings on GitHub
              </a>
            ) : null}
            <Button variant="danger-ghost" onClick={onForget} loading={forget.busy}>
              Forget this App…
            </Button>
            <Feedback error={forget.error} />
          </div>
        </>
      ) : app.source === "setup" ? (
        <>
          <p className="setup-done-line">
            <Icon name="circle-check" className="setup-done-icon" />
            <span>
              People sign in with <strong>{app.name ?? "this GitHub App"}</strong>, and CI uploads can use it instead of tokens on the repositories it is
              installed on.
            </span>
          </p>
          <AppFacts app={app} />
          <p className="setup-intro">
            Installing it on more repositories, or fewer, happens on GitHub; GitHub then sends you to the <Link to="/github/setup">GitHub App page</Link>,
            which links the repositories to a project.
          </p>
          <div className="form-actions">
            {app.install_url ? (
              <a className={buttonClass({ variant: "primary" })} href={app.install_url} rel="noreferrer">
                <Icon name="external" size={14} />
                <span>Change repositories on GitHub</span>
              </a>
            ) : null}
            {app.html_url ? (
              <a className={buttonClass({ variant: "secondary" })} href={app.html_url} rel="noreferrer">
                App settings on GitHub
              </a>
            ) : null}
            <Button variant="danger-ghost" onClick={onForget} loading={forget.busy}>
              Forget this App…
            </Button>
            <Feedback error={forget.error} />
          </div>
        </>
      ) : (
        <>
          {app.unreadable ? (
            <Callout tone="notice" role="alert" className="setup-outcome">
              An App is stored, but it was saved under another <code>COSMOS_SECRET_KEY</code> and cannot be read. Register a new one.
            </Callout>
          ) : null}
          {app.source === "oauth" ? (
            <p className="setup-intro">
              Sign-in uses the OAuth app set by <code>COSMOS_GITHUB_CLIENT_ID</code>, which asks for the <code>repo</code> scope. Register a GitHub App
              below while it keeps working: the App takes over once you remove <code>COSMOS_GITHUB_CLIENT_ID</code> and{" "}
              <code>COSMOS_GITHUB_CLIENT_SECRET</code> and restart the server.
            </p>
          ) : null}
          <p className="setup-intro">
            cosmos signs people in with a GitHub App that this server owns. GitHub creates it from the manifest below in one step; the server then stores
            its keys encrypted with <code>COSMOS_SECRET_KEY</code>. Prefer environment variables? Create the App by hand from{" "}
            <code>deploy/github-app-manifest.json</code> and set the <code>COSMOS_GITHUB_*</code> variables instead.
          </p>
          <form className="setup-app-form" onSubmit={create} noValidate>
            <fieldset className="setup-install-choice">
              <legend className="field-label">Who can install it</legend>
              <label>
                <input type="radio" name="app-visibility" value="public" checked={visibility === "public"} onChange={() => setVisibility("public")} />
                <span>
                  Any account <span className="muted">(anyone can install it on their repositories; signing in still takes a project)</span>
                </span>
              </label>
              <label>
                <input type="radio" name="app-visibility" value="private" checked={visibility === "private"} onChange={() => setVisibility("private")} />
                <span>
                  Only the account that owns it <span className="muted">(you can make it public later on GitHub)</span>
                </span>
              </label>
            </fieldset>
            <Field
              label="Organisation (optional)"
              error={ownerProblem}
              hint={ownerProblem ? undefined : "Empty: the App belongs to the account you are signed in to on GitHub. An organisation needs you as its owner."}
            >
              {(id, describedBy) => (
                <Input
                  id={id}
                  value={owner}
                  onChange={(e) => setOwner(e.target.value.trim())}
                  placeholder="your GitHub account"
                  aria-invalid={ownerProblem ? true : undefined}
                  aria-describedby={describedBy}
                  spellCheck={false}
                  autoCapitalize="off"
                />
              )}
            </Field>
            <div className="setup-create">
              <Button type="submit" variant="primary" loading={start.busy || Boolean(post)}>
                {post ? "Opening GitHub…" : start.busy ? "Preparing…" : "Create the App on GitHub"}
              </Button>
              <Feedback error={start.error} />
            </div>
          </form>
          <details className="setup-manifest">
            <summary>
              <DisclosureIcon />
              The manifest cosmos sends
            </summary>
            <pre className="code small">{JSON.stringify({ ...state.manifest, public: visibility === "public" }, null, 2)}</pre>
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
      <p className="setup-intro">Sign in from this browser to become the site admin.</p>
      <div className="form-actions setup-sign-in">
        {state.sign_in.github ? (
          <a className={buttonClass({ variant: "primary" })} href="/auth/login?next=/setup">
            Sign in with GitHub
          </a>
        ) : null}
        {state.sign_in.dev ? (
          <form className="inline-form" method="get" action="/auth/dev-login">
            <input type="hidden" name="next" value="/setup" />
            <label htmlFor="setup-dev-login" className="sr-only">
              Login name
            </label>
            <Input id="setup-dev-login" name="login" value={login} onChange={(e) => setLogin(e.target.value)} placeholder="login" pattern={"[A-Za-z0-9\\-]+"} required />
            <Button type="submit">Dev login</Button>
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
        <p className="setup-intro">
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
      <p className="setup-intro">Runs live in projects. Link repositories and invite people in the project&apos;s settings later.</p>
      {placeholder ? (
        <p className="setup-intro">
          When it created its database, cosmos made an empty project, <span className="mono">{placeholder.slug}</span>. Create your first project in its
          place, or keep it and give it a name in its <Link to={`/p/${placeholder.slug}/settings`}>settings</Link>.
        </p>
      ) : null}
      <fieldset className="form-grid setup-project-fields" disabled={create.busy}>
        <Field label="Name">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Evals" />}</Field>
        <Field label="URL" error={effective && problem ? problem : undefined}>
          {(id, describedBy) => (
            <span className="input-prefix">
              <span className="input-prefix-text mono" aria-hidden="true">
                /p/
              </span>
              <Input
                id={id}
                className="mono"
                value={effective}
                onChange={(e) => {
                  setSlugEdited(true);
                  setSlug(e.target.value.toLowerCase());
                }}
                maxLength={39}
                aria-invalid={effective && problem ? true : undefined}
                aria-describedby={describedBy}
                placeholder="evals"
              />
            </span>
          )}
        </Field>
        {placeholder ? (
          <Checkbox
            className="form-row-wide setup-replace"
            checked={replace}
            onChange={(e) => setReplace(e.target.checked)}
            label={
              <span>
                Delete the empty project <span className="mono">{placeholder.slug}</span>
              </span>
            }
          />
        ) : null}
      </fieldset>
      <div className="form-actions">
        <Button type="submit" variant="primary" loading={create.busy} disabled={!name.trim() || Boolean(problem)}>
          {create.busy ? "Creating…" : "Create project"}
        </Button>
        <Feedback error={create.error} />
      </div>
    </form>
  );
}

function StorageStep({ state, check, onCheck }: { state: SetupState; check?: StorageCheck; onCheck: (c: StorageCheck) => void }) {
  const run = useAction();
  const storage = check ?? state.storage!;
  const disk = storage.disk;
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
              <DiskBar pct={disk.pct} warn={storage.warn_pct} refuse={storage.refuse_pct} className="setup-disk" />
            </dd>
          </div>
        ) : null}
      </dl>
      <div className="form-actions">
        <Button loading={run.busy} onClick={() => run.run(async () => onCheck(await api.checkStorage()))}>
          {run.busy ? "Checking…" : check ? "Check again" : "Check storage"}
        </Button>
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
  const toast = useToast();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = email.trim();
    if (await save.run(async () => onState(await api.setContact(value)))) toast(value ? "Contact email saved" : "Contact email removed");
  };
  return (
    <form onSubmit={submit}>
      <p className="setup-intro">Shown to people who sign in but cannot open any project yet, so they know whom to ask. Leave it empty for none.</p>
      <div className="inline-form">
        <label htmlFor="setup-email" className="sr-only">
          Contact email
        </label>
        <Input id="setup-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="evals-admins@example.org" maxLength={254} disabled={save.busy} />
        <Button type="submit" loading={save.busy} disabled={email.trim() === (state.contact_email ?? "")}>
          Save
        </Button>
        <Feedback error={save.error} />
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
          <ButtonLink to="/" variant="primary">
            Open cosmos
          </ButtonLink>
        ) : (
          <a className={buttonClass({ variant: "primary" })} href="/auth/login?next=/setup">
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
  const toast = useToast();
  const reload = () => api.setup().then(setFresh, (e: unknown) => toast(errorMessage(e)));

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
  // outside the signed-in app's layout, so with its own toasts and confirmations
  return (
    <ToastProvider>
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
    </ToastProvider>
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
