// The project's studies (`/p/:project/studies`, docs/specs/14 §2.9). Package 14-B lands the route with this
// stub; package 14-E builds the page (the table, its states, the panel's registration).
import { useParams } from "react-router-dom";
import { PageHeader } from "../components/ui";
import { useDocumentTitle, useMe } from "../hooks";
import { projectName } from "../lib/projects";

export function StudiesPage() {
  const { project = "" } = useParams();
  useDocumentTitle("Studies", [projectName(useMe(), project)]);
  return (
    <div className="page">
      <PageHeader title="Studies" />
    </div>
  );
}
