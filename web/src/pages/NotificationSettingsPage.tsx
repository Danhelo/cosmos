import { useEffect, useState, type FormEvent } from "react";
import { api, type NotificationKind, type NotificationPrefs } from "../api";
import { Feedback, useAction } from "../components/Forms";
import { Async } from "../components/States";
import { Button, Checkbox, PageHeader } from "../components/ui";
import { useAsync, useDocumentTitle, useMe, useReloadMe } from "../hooks";
import { KINDS } from "../lib/notifications";
import { ACCOUNT_CRUMB } from "../lib/shell";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function EmailForm({ prefs, onSaved }: { prefs: NotificationPrefs; onSaved: (p: NotificationPrefs) => void }) {
  const [email, setEmail] = useState(prefs.email ?? "");
  const save = useAction();
  useEffect(() => setEmail(prefs.email ?? ""), [prefs.email]);
  const invalid = email.trim() !== "" && !EMAIL.test(email.trim());
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let saved: NotificationPrefs | undefined;
    if (await save.run(async () => (saved = await api.putNotificationPrefs({ email: email.trim() })), email.trim() ? "Saved." : "Address removed.")) onSaved(saved!);
  };
  return (
    <form className="inline-form" onSubmit={submit}>
      <label className="field grow">
        <span className="field-label">Email address</span>
        <input type="text" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.org" maxLength={254} aria-invalid={invalid || undefined} autoComplete="email" />
      </label>
      <Button type="submit" variant="primary" size="sm" className="field-btn" loading={save.busy} disabled={invalid || email.trim() === (prefs.email ?? "")}>
        Save
      </Button>
      <Feedback error={save.error} done={save.done} />
    </form>
  );
}

/** The one review preference (spec 12 §12.2): open an L2 study in blind review while it has claims to answer. */
function BlindReview() {
  const me = useMe();
  const reloadMe = useReloadMe();
  const change = useAction();
  if (!me) return null;
  const toggle = async (value: boolean) => {
    if (await change.run(() => api.patchMe({ review_blind: value }), "Saved.")) await reloadMe();
  };
  return (
    <section className="panel" aria-labelledby="review-heading">
      <h2 id="review-heading" className="panel-title">
        L2 studies
      </h2>
      <Checkbox label="Always start in blind review" checked={Boolean(me.review_blind)} disabled={change.busy} onChange={(e) => toggle(e.target.checked)} />
      <p className="small muted">A study then opens on the claims you have not answered, with L2&apos;s verdicts and the recount hidden until you answer each one.</p>
      <Feedback error={change.error} done={change.done} />
    </section>
  );
}

/** `/settings/notifications`: the email address and, per kind, the bell and email switches. */
export function NotificationSettingsPage() {
  useDocumentTitle("Notifications", [ACCOUNT_CRUMB]);
  const loaded = useAsync(() => api.notificationPrefs(), []);
  const [prefs, setPrefs] = useState<NotificationPrefs>();
  const current = prefs ?? loaded.data;
  const change = useAction();
  const toggle = async (kind: NotificationKind, channel: "web" | "email", value: boolean) => {
    if (!current) return;
    // show it at once; the answer is the truth
    setPrefs({ ...current, items: current.items.map((i) => (i.kind === kind ? { ...i, [channel]: value } : i)) });
    let saved: NotificationPrefs | undefined;
    const ok = await change.run(async () => (saved = await api.putNotificationPrefs({ items: [{ kind, [channel]: value }] })));
    setPrefs(ok ? saved : current);
  };
  return (
    <>
      {/* Notifications is where "Settings" leads: that crumb is no link here */}
      <PageHeader crumbs={[{ label: ACCOUNT_CRUMB.label }, { label: "Notifications" }]} title="Notifications" meta={["What reaches you in the bell, the inbox and by email"]} />
      <Async state={loaded} rows={6}>
        {() =>
          current ? (
            <>
              {current.email_available ? (
                <section className="panel" aria-labelledby="email-heading">
                  <h2 id="email-heading" className="panel-title">
                    Email
                  </h2>
                  <p className="small muted">
                    Mentions are emailed within a minute (several at once arrive as one email); everything else you choose comes in one digest a day. Emails are plain text
                    with links: they never hold transcript text, only the comment that mentions you.
                  </p>
                  <EmailForm prefs={current} onSaved={setPrefs} />
                  {!current.email ? <p className="notice small">Add an address to get emails; until then cosmos only shows notifications here and in the bell.</p> : null}
                </section>
              ) : null}
              <section className="panel" aria-labelledby="kinds-heading">
                <h2 id="kinds-heading" className="panel-title">
                  What you hear about
                </h2>
                <div className="table-wrap">
                  <table className="table prefs-table">
                    <thead>
                      <tr>
                        <th scope="col">Notification</th>
                        <th scope="col" className="num">
                          Bell and inbox
                        </th>
                        {current.email_available ? (
                          <th scope="col" className="num">
                            Email
                          </th>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody>
                      {KINDS.map(({ kind, label, hint }) => {
                        const item = current.items.find((i) => i.kind === kind);
                        if (!item) return null;
                        return (
                          <tr key={kind}>
                            <th scope="row">
                              <span className="prefs-label">{label}</span>
                              <span className="muted small block">{hint}</span>
                            </th>
                            <td className="num">
                              <input type="checkbox" checked={item.web} onChange={(e) => toggle(kind, "web", e.target.checked)} aria-label={`${label} in the bell and inbox`} />
                            </td>
                            {current.email_available ? (
                              <td className="num">
                                <input type="checkbox" checked={item.email} onChange={(e) => toggle(kind, "email", e.target.checked)} aria-label={`${label} by email`} />
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <Feedback error={change.error} />
                {!current.email_available ? <p className="small muted">This server sends no email, so notifications show in the bell and the inbox only.</p> : null}
              </section>
              <BlindReview />
            </>
          ) : null
        }
      </Async>
    </>
  );
}
