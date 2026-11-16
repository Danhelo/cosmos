// The rail beside a document (docs/specs/16 §2): its outline, the reports shelf and a block's thread. The aside is
// the column, with the edge and the handle that sets its width; its body holds still beside the text and scrolls
// within itself, so a long shelf never carries the outline or the handle away.
import type { ReactNode } from "react";
import { ColumnHandle, cx } from "../ui";

const ID = "reports-rail";

export function ReportRail({ label = "Reports", resizable = false, className, children }: { label?: string; resizable?: boolean; className?: string; children: ReactNode }) {
  return (
    <aside id={resizable ? ID : undefined} className={cx("report-rail", className)} aria-label={label}>
      {resizable ? <ColumnHandle kind="reports" controls={ID} /> : null}
      <div className="report-rail-body">{children}</div>
    </aside>
  );
}
