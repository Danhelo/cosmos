import { PageHeader } from "../components/ui";
import { useDocumentTitle } from "../hooks";
import { GLOSSARY, GLOSSARY_GROUPS, MA_AUTO_EVALS_URL } from "../lib/glossary";
import { GUIDE_CRUMB } from "../lib/guide";

/** `/guide/glossary`: every word cosmos uses, from lib/glossary.ts (the same definitions the badges show). */
export function GuideGlossaryPage() {
  useDocumentTitle("Glossary", [GUIDE_CRUMB]);
  return (
    <>
      <PageHeader crumbs={[GUIDE_CRUMB, { label: "Glossary" }]} title="Glossary" meta={["The words cosmos uses, and what they mean"]} />
      <p className="guide-lede">
        Most of cosmos works on any Inspect log. The last two groups are for runs from{" "}
        <a href={MA_AUTO_EVALS_URL} target="_blank" rel="noopener noreferrer">
          ma-auto-evals
        </a>
        , a research repository for automated auditing of multi-agent evals: audits made with its orbit_audit framework, and the studies of its L2 auditor. A word with a dotted underline anywhere in the app shows its definition here on hover or focus.
      </p>
      {GLOSSARY_GROUPS.map((group) => (
        <section key={group.id} className="glossary-group" aria-labelledby={`glossary-${group.id}`}>
          <h2 id={`glossary-${group.id}`} className="glossary-title">
            {group.title}
          </h2>
          <p className="muted small">{group.intro}</p>
          <dl className="glossary-list">
            {GLOSSARY.filter((e) => e.group === group.id).map((e) => (
              <div key={e.id} id={e.id} className="glossary-entry">
                <dt>
                  {e.term}
                  {e.aka?.length ? <span className="glossary-aka"> also {e.aka.join(", ")}</span> : null}
                </dt>
                <dd>{e.definition}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </>
  );
}
