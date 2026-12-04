# Third-party notices

cosmos itself is under the [MIT license](LICENSE). The built web app, the Python package and the Docker image
also carry other people's work, under the licences below. The full texts ship with each: the font licences in
the web app's `licenses/` folder (`web/public/licenses/` in this repository, `cosmos/web/licenses/` in the
wheel, `/app/web/dist/licenses/` in the image), and each Python package's own licence in its `.dist-info`
folder.

## Fonts (in the web app)

The web app serves these fonts itself (Latin subset, WOFF2), each under the SIL Open Font License 1.1:

| Font | Copyright | Licence text |
|---|---|---|
| Geist | Vercel, with basement.studio | `licenses/OFL-Geist.txt` |
| Instrument Serif | The Instrument Serif Project Authors | `licenses/OFL-InstrumentSerif.txt` |
| IBM Plex Mono | IBM Corp. | `licenses/OFL-IBMPlexMono.txt` |

## JavaScript (bundled into the web app)

All under the MIT license, each with its authors' copyright: `react` and `react-dom`, `react-router-dom`,
`@xyflow/react`, `@tanstack/react-virtual` and `html-to-image` (`web/package.json` has the versions; each
package's `LICENSE` is in `web/node_modules` after `npm ci`).

## Python (installed with the package; bundled in the image)

The CLI needs `httpx` (BSD-3-Clause), `typer` (MIT) and, before Python 3.14, `zipfile-zstd` (MIT) with
`zstandard` (BSD-3-Clause). The server extra adds, among others, `fastapi` (MIT), `starlette`
(BSD-3-Clause), `uvicorn` (BSD-3-Clause), `sqlalchemy` (MIT), `alembic` (MIT), `pydantic` and
`pydantic-settings` (MIT), `cryptography` (Apache-2.0 or BSD-3-Clause), `python-multipart` (Apache-2.0),
`inspect-ai` (MIT), `mcp` (MIT) and `jsonschema` (MIT); the `s3` extra adds `boto3` (Apache-2.0). None is
under the GPL or the AGPL. Worth knowing:

- `psycopg` and `psycopg-binary` are under the GNU LGPL 3.0. cosmos uses them unmodified, as a separately
  installed library; the binary wheel in the image bundles `libpq` (PostgreSQL License) and OpenSSL
  (Apache-2.0). Their source is at <https://github.com/psycopg/psycopg>.
- `certifi` (the Mozilla CA bundle) is under the Mozilla Public License 2.0, unmodified.
- `agent-client-protocol`, which `inspect-ai` needs, declares no licence in its metadata; its repository
  and its `licenses/LICENSE` are Apache-2.0.

`uv pip list` (or `pip-licenses`) in the image or a server install lists every installed package with its
licence.
