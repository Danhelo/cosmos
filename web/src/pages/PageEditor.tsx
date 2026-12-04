// The page editor (docs/specs/16 §2.6): a page's title and its Markdown, with the text rendered beside it (under
// it below 1100px) as spec 15's Markdown, without margin or checks. `/pages/new?study={slug}` or `?run={slug}`
// adds a page; `/pages/:id/edit` edits one. ⌘Enter or Ctrl+Enter publishes. Leaving with unsaved text asks first:
// Cancel, the browser's back and in-app navigation through the dialog, closing the tab through the browser's own
// prompt. The draft lives in this component only. A role that may not write the page (the server's rule) opens the
// page, or a new page's study or run, and a slug that names nothing is never asked for.
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { UNSAFE_NavigationContext, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type PageCreate, type PageDoc } from "../api";
import { ErrorBox } from "../components/States";
import { Button, Dialog, Field, Input, Markdown, PageHeader, Textarea, useArrival, type Crumb } from "../components/ui";
import { WriteupLoading } from "../components/reports/StudyWriteup";
import { useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { projectName, projectPath, roleIn } from "../lib/projects";
import { editorState, isSlug } from "../lib/reports";
import { noteParent, notePage } from "../lib/scope";
import { blocksSource } from "../lib/writeup";
import { ItemNotFound, NotFound } from "./NotFound";

/** The preview follows the text this long after typing stops. */
const PREVIEW_MS = 200;

type Target = { kind: "study" | "run"; slug: string; name: string | null };

/** The value after it has stopped changing for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

type Navigator = { push: (...args: unknown[]) => void; replace: (...args: unknown[]) => void };

/**
 * While `dirty`, leaving asks `ask()` first: in-app navigation (the router's push and replace), the browser's
 * back (a guard entry in the history that a back press lands on) and closing the tab (`beforeunload`). Returns
 * `leave`, which navigates without asking (after a save, or once the person chose to discard).
 */
function useLeaveGuard(dirty: boolean, ask: () => Promise<boolean>) {
  const { navigator } = useContext(UNSAFE_NavigationContext) as unknown as { navigator: Navigator };
  const navigate = useNavigate();
  const free = useRef(false);
  const guarded = useRef(false);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const askRef = useRef(ask);
  askRef.current = ask;

  // in-app navigation: asked first, then made in place of the guard entry
  useEffect(() => {
    if (!dirty) return;
    const { push, replace } = navigator;
    const through = (fn: (...args: unknown[]) => void) =>
      (...args: unknown[]) => {
        if (free.current) return fn.apply(navigator, args);
        void askRef.current().then((ok) => {
          if (!ok) return;
          free.current = true;
          (guarded.current ? replace : fn).apply(navigator, args);
        });
      };
    navigator.push = through(push);
    navigator.replace = through(replace);
    return () => {
      navigator.push = push;
      navigator.replace = replace;
    };
  }, [dirty, navigator]);

  // the browser's back: a guard entry with this address, which a back press leaves first
  useEffect(() => {
    if (!dirty || guarded.current) return;
    try {
      window.history.pushState(window.history.state, "", window.location.href);
      guarded.current = true;
    } catch {
      // no guard: back leaves without asking, as before
    }
  }, [dirty]);
  useEffect(() => {
    const onPop = () => {
      if (!guarded.current || free.current) return;
      guarded.current = false;
      if (!dirtyRef.current) {
        window.history.back();
        return;
      }
      window.history.pushState(window.history.state, "", window.location.href);
      guarded.current = true;
      void askRef.current().then((ok) => {
        if (!ok) return;
        free.current = true;
        window.history.go(-2);
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // closing the tab or reloading: the browser's own prompt
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);

  return useCallback(
    (to: string) => {
      free.current = true;
      // in place of the guard entry (or the editor's), so back from the page does not land on a stale editor
      navigate(to, { replace: true });
    },
    [navigate],
  );
}

/** `Discard changes`: the one question before unsaved text is lost. */
function useDiscardDialog(): [ReactNode, () => Promise<boolean>] {
  const [pending, setPending] = useState<((ok: boolean) => void) | null>(null);
  const ask = useCallback(() => new Promise<boolean>((resolve) => setPending(() => resolve)), []);
  const answer = (ok: boolean) => {
    pending?.(ok);
    setPending(null);
  };
  const dialog = (
    <Dialog
      open={pending !== null}
      onClose={() => answer(false)}
      title="Discard changes"
      size={480}
      footer={
        <>
          <Button variant="ghost" onClick={() => answer(false)}>
            Keep editing
          </Button>
          <Button variant="danger" onClick={() => answer(true)}>
            Discard
          </Button>
        </>
      }
    >
      What you wrote here is not kept.
    </Dialog>
  );
  return [dialog, ask];
}

export function PageEditor() {
  const { id } = useParams();
  const [params] = useSearchParams();
  if (id !== undefined) return <EditExisting id={id} />;
  const study = params.get("study");
  const run = params.get("run");
  // a page is added to one run's or one study's reports: without one (or with both) there is nothing to add to
  if (!study === !run)
    return (
      <div className="page page-reading">
        <ItemNotFound title="Add a page from a report">Open a run's or a study's Reports and choose Add a page there.</ItemNotFound>
      </div>
    );
  const kind = study ? "study" : "run";
  const slug = (study ?? run)!;
  if (!isSlug(slug)) return <NotFound />;
  return <AddPage key={`${kind}:${slug}`} kind={kind} slug={slug} />;
}

/** A new page: the study or run it goes on is read first, for its name and its project. */
function AddPage({ kind, slug }: { kind: "study" | "run"; slug: string }) {
  const me = useMe();
  const of = useAsync<{ name: string | null; project: string }>(() => (kind === "study" ? api.study(slug) : api.run(slug)), [kind, slug]);
  // the sidebar shows the study's or run's project and place while the editor is open
  useLayoutEffect(() => {
    noteParent("page:new", `${kind}:${slug}`);
    return () => noteParent("page:new", undefined);
  }, [kind, slug]);
  if (of.error instanceof ApiError && of.error.status === 404) return <NotFound />;
  if (of.error) {
    return (
      <div className="page page-editor-page">
        <ErrorBox error={of.error} onRetry={of.reload} />
      </div>
    );
  }
  // the role is read once the viewer is known, so the editor does not send them away while it loads
  if (!of.data || !me) {
    return (
      <div className="page page-editor-page">
        <WriteupLoading />
      </div>
    );
  }
  // a role that may not add a page here opens the study or run
  if (editorState(roleIn(me, of.data.project)) === "away") return <Away to={targetPathOf({ kind, slug })} />;
  return <Editor target={{ kind, slug, name: of.data.name }} project={of.data.project} />;
}

function EditExisting({ id }: { id: string }) {
  const me = useMe();
  const page = useAsync(() => api.page(id), [id]);
  useEffect(() => {
    if (!/^\d+$/.test(id)) return;
    if (page.data && String(page.data.id) === id) notePage(id, page.data);
    else if (page.error) notePage(id, null);
  }, [id, page.data, page.error]);
  if (!/^\d+$/.test(id) || (page.error instanceof ApiError && (page.error.status === 404 || page.error.status === 410))) return <NotFound />;
  if (page.error) {
    return (
      <div className="page page-editor-page">
        <ErrorBox error={page.error} onRetry={page.reload} />
      </div>
    );
  }
  if (!page.data || String(page.data.id) !== id) {
    return (
      <div className="page page-editor-page">
        <WriteupLoading />
      </div>
    );
  }
  // a page the viewer may not edit (or has not seen yet) opens as the page, and so does one past the server's
  // 5,000 blocks, which is not sent whole: editing it would cut it
  if (editorState(roleIn(me, page.data.project), page.data) === "away") return <Away to={`/pages/${page.data.id}`} />;
  return <Editor key={id} target={page.data.target} page={page.data} />;
}

/** Where the editor does not open: the page itself, or a new page's study or run, in place of the editor. */
function Away({ to }: { to: string }) {
  const navigate = useNavigate();
  useEffect(() => {
    void navigate(to, { replace: true });
  }, [navigate, to]);
  return null;
}

function targetPathOf(target: Pick<Target, "kind" | "slug">): string {
  return target.kind === "study" ? `/studies/${encodeURIComponent(target.slug)}` : `/runs/${encodeURIComponent(target.slug)}`;
}

/** The source of a page as it was saved: its blocks' Markdown at their lines (the server keeps the file's text). */
function pageSource(page: PageDoc): string {
  return blocksSource(page.doc?.blocks ?? []);
}

function Editor({ target, page, project = page?.project }: { target: Target; page?: PageDoc; project?: string }) {
  const me = useMe();
  const editing = page !== undefined;
  useEnterProject(project);
  const [title, setTitle] = useState(page?.title ?? "");
  const [text, setText] = useState(() => (page ? pageSource(page) : ""));
  const [errors, setErrors] = useState<{ title?: string; text?: string }>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const preview = useSettled(text, PREVIEW_MS);
  const initial = useRef({ title, text });
  const dirty = !busy && (title !== initial.current.title || text !== initial.current.text);
  const [dialog, ask] = useDiscardDialog();
  const leave = useLeaveGuard(dirty, ask);
  const arrive = useArrival(true, page ? `page:${page.id}` : `${target.kind}:${target.slug}`);

  const targetPath = targetPathOf(target);
  const back = page ? `/pages/${page.id}` : targetPath;
  const heading = editing ? "Edit page" : "Add a page";
  useDocumentTitle(heading, page ? [page.title] : []);

  const crumbs: Crumb[] = [
    ...(project ? [{ label: projectName(me, project), to: projectPath(project) }] : []),
    ...(project ? [{ label: target.kind === "study" ? "Studies" : "Runs", to: projectPath(project, target.kind === "study" ? "/studies" : "/runs") }] : []),
    { label: page?.target.name ?? target.name ?? target.slug, to: targetPath },
    ...(page ? [{ label: page.title, to: `/pages/${page.id}` }] : []),
    { label: heading },
  ];

  const publish = async () => {
    if (busy) return;
    const next = { title: title.trim() ? undefined : "Give the page a title", text: text.trim() ? undefined : "Write something first" };
    setErrors(next);
    if (next.title || next.text) return;
    setBusy(true);
    setFailed(null);
    try {
      const saved = page
        ? await api.patchPage(page.id, { title: title.trim(), body: text })
        : await api.createPage({ ...(target.kind === "study" ? { study: target.slug } : { run: target.slug }), title: title.trim(), body: text } as PageCreate);
      leave(`/pages/${saved.id}`);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void publish();
    }
    // Esc does nothing in the fields (the shortcuts leave a text box alone)
  };

  const cancel = async () => {
    if (dirty && !(await ask())) return;
    leave(back);
  };

  return (
    <div className="page page-editor-page">
      <PageHeader className="page-editor-head" crumbs={crumbs} title={heading} />
      <div className={["page-editor", arrive].filter(Boolean).join(" ")}>
        <form
          className="page-editor-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void publish();
          }}
        >
          <Field label="Title" error={errors.title}>
            {(fieldId, describedBy) => (
              <Input id={fieldId} aria-describedby={describedBy} aria-invalid={errors.title ? true : undefined} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} onKeyDown={onKey} autoFocus={!editing} />
            )}
          </Field>
          <Field label="Text (Markdown)" error={errors.text}>
            {(fieldId, describedBy) => (
              <Textarea id={fieldId} aria-describedby={describedBy} aria-invalid={errors.text ? true : undefined} className="page-editor-text mono" rows={16} value={text} maxLength={100_000} spellCheck onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
            )}
          </Field>
          <div className="page-editor-actions">
            <Button type="submit" variant="primary" loading={busy}>
              {editing ? "Save" : "Publish"}
            </Button>
            <Button onClick={() => void cancel()}>Cancel</Button>
          </div>
          {failed ? (
            <p role="alert" className="error-text page-editor-error">
              {failed}
            </p>
          ) : null}
        </form>
        <section className="page-editor-preview" aria-labelledby="page-editor-preview">
          <h2 id="page-editor-preview" className="page-editor-preview-label">
            Preview
          </h2>
          {preview.trim() ? <Markdown text={preview} headingBase={1} className="prose-lg" /> : null}
        </section>
      </div>
      {dialog}
    </div>
  );
}
