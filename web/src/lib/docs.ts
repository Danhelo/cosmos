// Where cosmos's own documentation lives. Every server links the project's docs on GitHub (they describe the
// software, whoever hosts it); the in-app guide (/guide) is the short version.

export const REPO_URL = "https://github.com/Danhelo/cosmos";
/** The docs folder: GitHub lists its pages and shows its README as the index. */
export const DOCS_URL = `${REPO_URL}/tree/main/docs`;

/** A page of the docs, by its path under `docs/` (`ci-upload.md`, `SPEC.md#v2-run-health`). */
export function docUrl(page: string): string {
  return `${REPO_URL}/blob/main/docs/${page}`;
}
