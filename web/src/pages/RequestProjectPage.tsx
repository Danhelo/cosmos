import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, type ProjectRequest } from "../api";
import { Feedback, useAction } from "../components/Forms";
import { ProjectAvatar, RequestStatusBadge } from "../components/Projects";
import { Async, Loading } from "../components/States";
import { Button, ButtonLink, PageHeader } from "../components/ui";
import { useAsync, useDocumentTitle, useMe, useReloadMe, type AsyncState } from "../hooks";
import { formatDate, plural, timeAgo } from "../lib/format";
import { MAX_LINK_REPOS, readPrefill } from "../lib/github";
import { gbToBytes, isSiteAdmin, parseRepos, projectPath, slugify, slugProblem } from "../lib/projects";

const REASON_MAX = 2000;

function RequestItem({ request }: { request: ProjectRequest }) {
  return (
    <li className="request-item">
      <div className="request-item-head">
        <ProjectAvatar slug={request.slug} name={request.name} size="sm" />
        <strong>{request.name}</strong>
        <span className="mono small muted">{request.slug}</span>
        <RequestStatusBadge status={request.status} />
        <span className="small muted push" title={formatDate(request.created_at)}>
          asked {timeAgo(request.created_at)}
        </span>
      </div>
      {request.status !== "pending" ? (
        <p className="small muted">
          {request.status === "approved" ? "Approved" : "Declined"}
          {request.decided_by ? ` by ${request.decided_by.login}` : ""}
          {request.decided_at ? ` ${timeAgo(request.decided_at)}` : ""}
          {request.note ? (
            <>
              : <q className="request-note">{request.note}</q>
            </>
          ) : (
            "."
          )}
        </p>
      ) : (
        <p className="small muted">A site admin reviews it. Its status shows here.</p>
      )}
      {request.project ? (
        <ButtonLink to={projectPath(request.project)} size="sm">
          Open {request.name}
        </ButtonLink>
      ) : null}
    </li>
  );
}

function MyRequests({ requests }: { requests: AsyncState<{ items: ProjectRequest[] }> }) {
  return (
    <section className="panel" aria-labelledby="requests-heading">
      <h2 id="requests-heading" className="panel-title">
        Your requests
      </h2>
      <Async state={requests} rows={2}>
        {({ items }) =>
          items.length ? (
            <ul className="request-list">
              {items.map((r) => (
                <RequestItem key={r.id} request={r} />
              ))}
            </ul>
          ) : (
            <p className="small muted">You have not asked for a project yet.</p>
          )
        }
      </Async>
    </section>
  );
}

export function RequestProjectPage() {
  const me = useMe();
  const reloadMe = useReloadMe();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [prefill] = useState(() => readPrefill(params));
  const siteAdmin = isSiteAdmin(me);
  const mode = me?.project_creation;
  const direct = siteAdmin;
  const title = direct ? "New project" : mode === "open" ? "Create a project" : "Request a project";
  useDocumentTitle(title);
  const requests = useAsync(() => (me && !siteAdmin ? api.projectRequests() : Promise.resolve({ items: [], total: 0 })), [me?.login, siteAdmin]);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [reposText, setReposText] = useState(prefill.repos.join("\n"));
  const [reason, setReason] = useState("");
  const [quota, setQuota] = useState("");
  const [touched, setTouched] = useState(false);
  const submit = useAction();

  if (!me) return <div className="page page-form"><Loading rows={6} /></div>;

  const effectiveSlug = slugEdited ? slug : slugify(name);
  const problem = slugProblem(effectiveSlug);
  const { repos, invalid } = parseRepos(reposText);
  const quotaBytes = gbToBytes(quota);
  const blocked = !direct && mode === "admin";
  const valid = name.trim() && !problem && !invalid.length && reason.length <= REASON_MAX && quotaBytes !== undefined;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!valid) return;
    // The setup page's installation, while the repositories are still the ones it offered.
    const fromInstallation = prefill.installationId !== null && repos.every((r) => prefill.repos.some((p) => p.toLowerCase() === r.toLowerCase()));
    const body = { slug: effectiveSlug, name: name.trim(), description: description.trim(), repos, installation_id: fromInstallation ? prefill.installationId : null };
    if (direct) {
      let created = "";
      const ok = await submit.run(async () => {
        created = (await api.createProject({ ...body, quota_bytes: quotaBytes })).slug;
      });
      if (ok) {
        await reloadMe();
        navigate(projectPath(created, "/settings"));
      }
      return;
    }
    let result: ProjectRequest | undefined;
    const ok = await submit.run(async () => {
      result = await api.requestProject({ ...body, reason: reason.trim() });
    }, "Request sent. A site admin reviews it; you will see the answer below and on your home page.");
    if (!ok || !result) return;
    if (result.status === "approved" && result.project) {
      await reloadMe();
      navigate(projectPath(result.project));
      return;
    }
    setName("");
    setSlug("");
    setSlugEdited(false);
    setDescription("");
    setReposText("");
    setReason("");
    setTouched(false);
    requests.reload();
  };

  return (
    <div className="page page-form">
      <PageHeader
        crumbs={[{ label: "Projects", to: "/" }, { label: title }]}
        title={title}
        actions={
          siteAdmin ? (
            <ButtonLink to="/admin/projects" size="sm">
              Review requests{me.pending_requests ? ` (${me.pending_requests})` : ""}
            </ButtonLink>
          ) : null
        }
      />

      {prefill.installationId !== null && !blocked ? (
        <div className="notice" role="note">
          The repositories come from the cosmos GitHub App installation you just set up. Once the project exists, their workflows can upload runs without a stored token.
          {prefill.dropped ? ` Only the first ${MAX_LINK_REPOS} are filled in (${plural(prefill.dropped, "more was", "more were")} left out): link the others in the project's settings once it exists.` : ""}
        </div>
      ) : null}
      {blocked ? (
        <div className="notice" role="note">
          On this server only site admins create projects. Ask one to set up a project for your team, or ask a project admin to invite <code>{me.login}</code>.
        </div>
      ) : (
        <form className="panel form-panel" onSubmit={onSubmit} noValidate>
          <p className="small muted form-intro">
            {direct
              ? "You become the project's first admin. Link repositories now or later in its settings."
              : mode === "open"
                ? "Your project is ready at once, with you as its admin."
                : "A site admin reviews your request. Once approved, you are the project's first admin and can invite your team."}
          </p>
          <fieldset className="form-grid" disabled={submit.busy}>
            <label className="form-row">
              <span className="form-label">Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required placeholder="Red team evals" autoFocus />
              {touched && !name.trim() ? <span className="field-error">Give the project a name.</span> : null}
            </label>
            <label className="form-row">
              <span className="form-label">URL</span>
              <span className="input-prefix">
                <span className="input-prefix-text mono" aria-hidden="true">
                  /p/
                </span>
                <input
                  className="mono"
                  value={effectiveSlug}
                  onChange={(e) => {
                    setSlugEdited(true);
                    setSlug(e.target.value.toLowerCase());
                  }}
                  maxLength={39}
                  aria-invalid={(touched || slugEdited) && problem ? true : undefined}
                  aria-describedby="slug-help"
                  placeholder="red-team"
                />
              </span>
              <span id="slug-help" className={(touched || slugEdited) && problem ? "field-error" : "field-help"}>
                {(touched || slugEdited) && problem ? problem : "Lower-case letters, digits and dashes. It cannot change later."}
              </span>
            </label>
            <label className="form-row form-row-wide">
              <span className="form-label">Description</span>
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={2000} placeholder="What this team evaluates" />
            </label>
            <label className="form-row form-row-wide">
              <span className="form-label">GitHub repositories (optional)</span>
              <textarea
                className="mono"
                value={reposText}
                onChange={(e) => setReposText(e.target.value)}
                rows={2}
                placeholder={"owner/name, one per line"}
                aria-invalid={invalid.length ? true : undefined}
                aria-describedby="repos-help"
              />
              <span id="repos-help" className={invalid.length ? "field-error" : "field-help"}>
                {invalid.length
                  ? `Not a repository: ${invalid.join(", ")}`
                  : repos.length
                    ? `Anyone who can read ${repos.length === 1 ? repos[0] : `these ${repos.length} repositories`} on GitHub can open the project (for a public repository: anyone who can push to it). Linking takes push access, so you need it yourself.`
                    : "Anyone who can read a linked private repository on GitHub, or push to a linked public one, can open the project. Linking takes push access. Without a link, only invited people can."}
              </span>
            </label>
            {!direct && mode !== "open" ? (
              <label className="form-row form-row-wide">
                <span className="form-label">Why does your team need it? (optional)</span>
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={REASON_MAX} placeholder="Who will use it and what for" />
                <span className="field-help">
                  {reason.length} / {REASON_MAX}
                </span>
              </label>
            ) : null}
            {direct ? (
              <label className="form-row">
                <span className="form-label">Storage quota (GB)</span>
                <input value={quota} onChange={(e) => setQuota(e.target.value)} inputMode="decimal" placeholder="server default" aria-invalid={quotaBytes === undefined ? true : undefined} />
                <span className={quotaBytes === undefined ? "field-error" : "field-help"}>
                  {quotaBytes === undefined ? "Enter a number of GB." : "Empty: the server default. 0: unlimited."}
                </span>
              </label>
            ) : null}
          </fieldset>
          <div className="form-actions">
            <Button type="submit" variant="primary" loading={submit.busy}>
              {submit.busy ? "Sending…" : direct || mode === "open" ? "Create project" : "Send request"}
            </Button>
            <Feedback error={submit.error} done={submit.done} />
          </div>
        </form>
      )}

      {!siteAdmin ? <MyRequests requests={requests} /> : null}
    </div>
  );
}
