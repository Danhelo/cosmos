import { Link } from "react-router-dom";
import { Empty } from "../components/States";
import { useDocumentTitle } from "../hooks";

export function NotFound() {
  useDocumentTitle("Not found");
  return (
    <div className="page page-narrow">
      <Empty title="Nothing at this address.">
        <Link to="/">Back to your projects</Link>
      </Empty>
    </div>
  );
}
