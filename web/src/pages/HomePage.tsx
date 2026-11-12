// Home (`/p/:project`, docs/specs/14 §2.8). Package 14-B lands the route with this stub; package 14-E builds the
// page (the study card, the latest runs, the panel's registration).
import { useParams } from "react-router-dom";
import { PageHeader } from "../components/ui";
import { useDocumentTitle, useMe } from "../hooks";
import { projectName } from "../lib/projects";

export function HomePage() {
  const { project = "" } = useParams();
  useDocumentTitle(projectName(useMe(), project));
  return (
    <div className="page page-reading">
      <PageHeader title="Latest" />
    </div>
  );
}
