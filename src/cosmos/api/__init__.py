"""HTTP API. `create_app` lives in `cosmos.api.app`; shared dependencies in `cosmos.api.deps`.

Router modules (`cosmos.api.<name>`) expose `router: APIRouter` and declare full paths
(`/api/...` or `/auth/...`), either per route or via `APIRouter(prefix="/api/...")`.
"""
