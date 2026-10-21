export function Pager({ offset, limit, total, onChange }: { offset: number; limit: number; total: number; onChange: (offset: number) => void }) {
  if (total <= limit) return null;
  const end = Math.min(offset + limit, total);
  return (
    <nav className="pager" aria-label="Pagination">
      <button type="button" className="btn btn-small" disabled={offset <= 0} onClick={() => onChange(Math.max(0, offset - limit))}>
        Previous
      </button>
      <span className="muted">
        {offset + 1}–{end} of {total}
      </span>
      <button type="button" className="btn btn-small" disabled={end >= total} onClick={() => onChange(offset + limit)}>
        Next
      </button>
    </nav>
  );
}
