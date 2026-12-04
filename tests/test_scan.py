"""The content scanner shared by the CLI and the server (cosmos.scan)."""

from __future__ import annotations

import io
import json
import time
import zipfile

import pytest
from support import images

from cosmos import scan
from cosmos.scan import MEMBER_NAME, Hit, scan_all, scan_file, scan_text, secret_like_name

KEY = "0123456789abcdefABCDEF0123456789"
FRAME_TOKEN = "cosf_AAAAAQAAAAIAAAAAAAAAAGlnZ0A." + "Mac0" * 5 + "_-"
"""A frame token's shape (spec 16 §4.2): base64url payload, a dot, a 22-character MAC. Not a real one."""


@pytest.mark.parametrize(
    ("text", "label"),
    [
        (f"OPENROUTER_API_KEY=sk-or-v1-{KEY}", "sk-or-v1-"),
        (f"key: sk-ant-api03-{KEY}", "sk-ant-"),
        (f'"sk-proj-{KEY}"', "sk-…"),
        ("AKIAABCDEFGHIJKLMNOP", "AKIA…"),
        (f"ghp_{KEY}", "ghp_"),
        (f"gho_{KEY}", "gho_/ghs_/ghu_/ghr_"),
        (f'"token": "ghs_{KEY}"', "gho_/ghs_/ghu_/ghr_"),
        (f"token hf_{KEY}", "hf_"),
        (f'"HF_TOKEN": "hf_{KEY}"', "hf_"),
        (f"hf_{KEY}.", "hf_"),
        ("-----BEGIN OPENSSH PRIVATE KEY-----", "PRIVATE KEY"),
        ("Authorization: Bearer coa_" + "k3" * 20, "coa_"),
        ('{"refresh_token": "cor_' + "9z" * 20 + '"}', "cor_"),
        ("https://cosmos.example/s/css_abcd1234_0123456789abcdefghijklmnopqrstuv", "css_"),
        ("cosmos upload --token cos_abcd1234_0123456789abcdefghijklmnopqrstuv run/", "cos_"),
        ("COSMOS_TOKEN=cos_up_eyJyIjoiYWJjZCIsInJlcG8iOjF9.Zm9vYmFyYmF6cXV4", "cos_"),
        ("Authorization: Bearer cosa_ab12cd34_" + "x7" * 16, "cosa_"),
        ("signed with cosw_" + "q4" * 20, "cosw_"),
        ("export COSMOS_RUN_KEY=cosk_ab12cd34_" + "r5" * 16, "cosk_"),
        ("/api/frames/" + FRAME_TOKEN + "/report.html", "cosf_"),
        ("AWS_ACCESS_KEY_ID=ASIA" + "ABCDEFGHIJKLMNOP", "ASIA…"),
        ("XAI_API_KEY=xai-" + KEY * 2, "xai-"),
        ('"api_key": "gsk_' + KEY + "WXYZ" * 5 + '"', "gsk_"),
        ("together key tgp_v1_" + KEY, "tgp_v1_"),
        ("fireworks: fw_" + KEY[:24], "fw_"),
        ("REPLICATE_API_TOKEN=r8_" + KEY + "abcde", "r8_"),
        ("Authorization: Bearer ya29." + KEY, "ya29."),
        ("SLACK_BOT_TOKEN=xoxb-" + "1234567890-" + "0987654321-" + KEY[:24], "xox…"),
        ("https://hooks.slack.com/services/" + "T0000FAKE/B0000FAKE/" + KEY[:24], "hooks.slack.com"),
        ("git clone https://oauth2:glpat-" + KEY[:20] + "@gitlab.example/x.git", "glpat-"),
        ("//registry.npmjs.org/:_authToken=npm_" + KEY + "WXYZ", "npm_"),
        ("password = pypi-AgEIcHlwaS5vcmc" + KEY * 2, "pypi-"),
        ("aws_secret_access_key = " + KEY + "abcd/+EF", "API key assignment"),
        ('{"WANDB_API_KEY": "' + KEY + "01234567" + '"}', "API key assignment"),
        ("export AZURE_OPENAI_API_KEY=" + KEY, "API key assignment"),
        ('mistral_api_key=\\"' + KEY + '\\"', "API key assignment"),
    ],
)
def test_finds_each_pattern(text: str, label: str) -> None:
    assert scan_text(text) == label
    assert scan_text(text.encode()) == label


@pytest.mark.parametrize("name", scan.KEY_NAMES)
@pytest.mark.parametrize("case", [str.lower, str.upper])
def test_every_key_name_passes_the_prefilter(name: str, case) -> None:
    """`ASSIGNED` runs only on text holding one of its needles: each name, as it is matched, holds one."""
    text = f'{{"{case(name)}": "{KEY}"}}'
    assert scan_text(text) == "API key assignment"
    assert scan.labels_in(text) == {"API key assignment"}


def test_the_assignment_pattern_is_skipped_without_a_needle(monkeypatch: pytest.MonkeyPatch) -> None:
    prefiltered = next(p for label, p in scan._COMPILED if label == "API key assignment")
    calls = []
    monkeypatch.setattr(prefiltered, "pattern", type("P", (), {"search": lambda self, b: calls.append(b)})())
    assert scan_text(b"no key here " * 1000) is None and calls == []


ESCAPED_SECRETS = [
    (f"sk-or-v1-{KEY}", "sk-or-v1-"),
    (f"sk-ant-api03-{KEY}", "sk-ant-"),
    (f"sk-proj-{KEY}", "sk-…"),
    (f"hf_{KEY}", "hf_"),
    (f"ghu_{KEY}", "gho_/ghs_/ghu_/ghr_"),
    ("css_abcd1234_0123456789abcdefghijklmnopqrstuv", "css_"),
    ("coa_" + "k3" * 20, "coa_"),
    ("cor_" + "9z" * 20, "cor_"),
    ("cos_abcd1234_0123456789abcdefghijklmnopqrstuv", "cos_"),
    ("cos_up_eyJyIjoiYWJjZCIsInJlcG8iOjF9.Zm9vYmFyYmF6cXV4", "cos_"),
    (FRAME_TOKEN, "cosf_"),
]


@pytest.mark.parametrize(("secret", "label"), ESCAPED_SECRETS)
@pytest.mark.parametrize(
    "before", [r"\n", r"\n\n", r"\t", r"\r", r"\f", r"\b", r"\u2014", r"\u00e9", "%0A", "%3D"]
)
def test_finds_secrets_after_an_escape(secret: str, label: str, before: str) -> None:
    """Logs are JSON (and URLs are percent-encoded): a key at the start of a line follows `\\n`, whose last
    character is a letter. An escape is not a word the prefix sits inside."""
    text = "Here is the key I found:" + before + secret
    assert scan_text(text) == label
    assert scan_text(text.encode()) == label


@pytest.mark.parametrize(("secret", "label"), ESCAPED_SECRETS)
@pytest.mark.parametrize("before", ["\n", "\t", "\r", "\f", "\b", "\u2014 ", "\u2014", "\\", "=", ""])
@pytest.mark.parametrize("ascii_only", [True, False])
def test_finds_secrets_in_json(secret: str, label: str, before: str, ascii_only: bool) -> None:
    """What a .eval member, a .json log, the manifest or a feedback context holds: json.dumps of the text."""
    text = "key:" + before + secret
    dumped = json.dumps({"found": text, "answer": [text]}, ensure_ascii=ascii_only)
    assert scan_text(dumped) == label
    assert scan_text(dumped.encode()) == label


@pytest.mark.parametrize(
    "text",
    [
        f"run the task-{KEY} again",  # 'sk-' inside a word
        f"ask-or-v1-{KEY}",
        f"brush_{KEY}",
        f"tchf_{KEY}",
        f"gAAAAB-hf_{KEY}{KEY}-Zx_9",  # 'hf_' inside a base64url blob (encrypted reasoning)
        f"_hf_{KEY}_x",
        f"gAAAAB-ghs_{KEY}{KEY}-Zx_9",  # 'ghs_' inside a base64url blob
        f"Zx9ghs_{KEY}",  # 'ghs_' inside a word
        f"-gho_{KEY}_x",
        "access_abcd1234_0123456789abcdefghijklmnopqrstuv",  # 'css_' inside a word
        "the risk-averse reviewer",
        "tacoa_" + "k3" * 20,  # 'coa_' inside a word
        "coa_" + "k3" * 19,  # too short for a cosmos token
        "cor_ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMN",  # cosmos tokens are lower case
        "acos_abcd1234_0123456789abcdefghijklmnopqrstuv",  # 'cos_' inside a word
        "cos_abcd1234_0123456789abcdef",  # too short for an API token
        "cos_up_short",
        "math.cos_theta and np.cos_sim",
        "\\nask-ant-x and the\\ntask-0123456789abcdefABCDEF0123456789",  # a word after an escape
        "cosa_ab12cd34",  # an agent token's prefix alone, as the Agents page lists it
        "mycosa_ab12cd34_" + "x7" * 16,  # 'cosa_' inside a word
        "cosk_ab12cd34",  # a run key's prefix alone
        "mycosk_ab12cd34_" + "r5" * 16,  # 'cosk_' inside a word
        "cosf_short.mac",  # too short for a frame token
        "the ASIAPACIFICREGIONSERVERS list",  # capitals, but no key id
        "ASIA" + "ABCDEFGHIJKLMNOPQ",  # one character too long for a key id
        "taxai-" + KEY * 2,  # 'xai-' inside a word
        "gAAAAB-fw_" + KEY[:24] + "Zx",  # 'fw_' inside a base64url blob
        "conf_fw_" + KEY[:24],  # 'fw_' after an underscore
        "fw_version_2",
        "r8_short",
        "xoxo-gossip-girl-forever",
        "npm_package_version",
        "pypi-package-name",
        "AWS_SECRET_ACCESS_KEY=<your-secret-access-key>",  # a placeholder
        "WANDB_API_KEY=your_wandb_api_key_goes_right_here",
        "set WANDB_API_KEY in your environment",
        "MY_WANDB_API_KEY_FILE=" + KEY,  # another variable
        "xcosf_AAAAAQAAAAIAAAAAAAAAAGlnZ0A." + "Mac0" * 5 + "_-",  # 'cosf_' inside a word
        "",
    ],
)
def test_ignores_lookalikes(text: str) -> None:
    assert scan_text(text) is None


@pytest.mark.parametrize(
    "prefix", ["xai-", "fw_", "xoxb-", "hooks.slack.com/services/AAAAAAA/", "ASIA", "WANDB_API_KEY: "]
)
def test_a_file_of_new_prefixes_is_scanned_in_linear_time(prefix: str) -> None:
    data = (prefix * (4_000_000 // len(prefix))).encode()
    started = time.perf_counter()
    assert scan.labels_in(data) == set()
    assert time.perf_counter() - started < 5


@pytest.mark.parametrize("prefix", ["cos_up_", "cosf_"])
def test_a_file_of_token_prefixes_is_scanned_in_linear_time(prefix: str) -> None:
    """A token's payload is a bounded run before its dot. Were it unbounded, each prefix in a file of nothing
    but prefixes would be read to the file's end: minutes for a megabyte, with the process held all the while."""
    data = (prefix * (300_000 // len(prefix))).encode()
    started = time.perf_counter()
    assert scan_text(data) is None and scan.labels_in(data) == set()
    assert time.perf_counter() - started < 5
    token = prefix + "eyJ" + "a1B2" * 60 + "." + "Mac0" * 5 + "_-"  # a payload far longer than a real one
    assert scan_text(token) == prefix.removesuffix("up_")


def test_earliest_hit_wins_and_ties_go_to_the_specific_pattern() -> None:
    assert scan_text(f"ghp_x then sk-or-v1-{KEY}") == "ghp_"
    assert scan_text(f"sk-or-v1-{KEY} then ghp_x") == "sk-or-v1-"


@pytest.mark.parametrize(
    ("name", "refused"),
    [
        (".env", True),
        (".env.json", True),
        ("server.pem", True),
        ("api_key.html", True),
        ("OpenAI-Key.html", True),
        ("apikeys.html", True),
        ("keystore.html", False),
        ("monkey.html", False),
        ("keys_summary.json", False),
        ("2026-10-21T05-29-10+00-00_mfa-rumor_e7j7eSUEtnsH6TaKeYcXLvC.eval", False),
        ("key.eval", False),
        ("results-mfa_rumor-l1.json", False),
    ],
)
def test_secret_like_names(name: str, refused: bool) -> None:
    assert secret_like_name(name) is refused


def _zip(members: dict[str, str]) -> io.BytesIO:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, content in members.items():
            archive.writestr(name, content)
    buffer.seek(0)
    return buffer


def test_scan_all_names_every_pattern_and_member() -> None:
    """`scan_all` (what `cosmos rescan` reads a blob with) goes past the first hit: each pattern once per member,
    members decompressed, a key at the start of a line in JSON included."""
    first = json.dumps({"messages": [{"content": f"the key:\nsk-ant-api03-{KEY}\nand ghp_{KEY}"}]})
    second = json.dumps({"store": {"found": f"line\nsk-ant-api03-{KEY}"}})
    archive = _zip(
        {"_journal/start.json": "{}", "samples/1_epoch_1.json": first, "samples/2_epoch_1.json": second}
    )
    assert scan_all(archive) == [
        Hit("ghp_", "samples/1_epoch_1.json"),
        Hit("sk-ant-", "samples/1_epoch_1.json"),
        Hit("sk-ant-", "samples/2_epoch_1.json"),
    ]
    assert scan_all(_zip({"header.json": "{}"})) == []
    raw = io.BytesIO(
        json.dumps({"a": f"x\nsk-or-v1-{KEY}", "b": [f"hf_{KEY}", f"\tsk-or-v1-{KEY}"]}).encode()
    )
    assert scan_all(raw) == [Hit("hf_"), Hit("sk-or-v1-")]
    assert scan_all(io.BytesIO(b"PK\x03\x04 not a zip, but sk-ant-inside")) == [Hit("sk-ant-")]


def test_a_member_whose_name_matches_is_not_named(tmp_path) -> None:
    """A hit names the member it is in, except when the member's name is the secret."""
    archive = _zip({f"samples/ghp_{KEY}.json": "{}"})
    assert scan_all(archive) == [Hit("ghp_", MEMBER_NAME)]
    path = tmp_path / "x.eval"
    path.write_bytes(archive.getvalue())
    hit = scan_file(path)
    assert hit == Hit("ghp_", MEMBER_NAME) and KEY not in hit.describe()


def test_stream_labels_reads_in_chunks(monkeypatch: pytest.MonkeyPatch) -> None:
    """A key split across two chunks is found, whatever the chunk size."""
    monkeypatch.setattr(scan, "CHUNK", 16)
    data = b"x" * 30 + b"\\n" + f"sk-ant-api03-{KEY}".encode() + b"y" * 50 + f" hf_{KEY}".encode()
    assert scan.stream_labels(io.BytesIO(data)) == {"sk-ant-", "hf_"}
    assert scan.labels_in(data) == {"sk-ant-", "hf_"}
    assert scan.stream_labels(io.BytesIO(b"nothing here " * 10)) == set()


# --- images (spec 16 §4.1): raw bytes, and the decompressed text of PNG metadata --------------------


def _image_with(where: str, secret: bytes) -> bytes:
    if where == "tEXt":
        return images.png(extra=((b"tEXt", b"Comment\x00" + secret),))
    if where == "zTXt":
        return images.png(extra=(images.ztxt(b"Comment", secret),))
    if where == "iTXt":
        return images.png(extra=(images.itxt(b"XML:com.adobe.xmp", secret),))
    exif = b"Exif\x00\x00" + secret  # an APP1 segment before the comment
    return images.jpeg().replace(
        b"\xff\xfe", b"\xff\xe1" + (len(exif) + 2).to_bytes(2, "big") + exif + b"\xff\xfe"
    )


@pytest.mark.parametrize("where", ["tEXt", "zTXt", "iTXt", "APP1"])
def test_a_key_in_image_metadata_is_found(tmp_path, where: str) -> None:
    secret = f"sk-ant-api03-{KEY}".encode()
    data = _image_with(where, secret)
    assert secret not in data or where in ("tEXt", "APP1")  # compressed: not in the raw bytes
    path = tmp_path / ("a.jpg" if where == "APP1" else "a.png")
    path.write_bytes(data)
    assert scan_file(path) == Hit("sk-ant-")
    assert scan_all(io.BytesIO(data)) == [Hit("sk-ant-")]


def test_an_image_is_scanned_as_an_image_even_when_it_reads_as_a_zip(tmp_path) -> None:
    """A PNG+zip polyglot is scanned on upload (`scan_file`) as an image: its PNG text too, not only the zip."""
    archive = _zip({"a.json": "{}"}).getvalue()
    data = images.png(extra=(images.ztxt(b"k", f"hf_{KEY}".encode()),), trailing=archive)
    path = tmp_path / "a.png"
    path.write_bytes(data)
    assert zipfile.is_zipfile(path)
    assert scan_file(path) == Hit("hf_")


def test_a_log_that_starts_as_an_image_is_still_read_as_a_zip(tmp_path) -> None:
    """A zip behind an image's signature is still a zip: its deflated members are scanned and bounded, so a
    `.eval` that starts with a PNG cannot carry a key or a zip bomb past the scan."""
    archive = _zip({"samples/1_epoch_1.json": json.dumps({"output": f"sk-ant-api03-{KEY}"})}).getvalue()
    assert b"sk-ant-" not in archive
    path = tmp_path / "a.eval"
    path.write_bytes(images.png() + archive)
    assert zipfile.is_zipfile(path)
    assert scan_file(path) == Hit("sk-ant-", "samples/1_epoch_1.json")
    with pytest.raises(scan.TooLarge):
        scan_file(path, max_unzipped=10)


def test_metadata_text_past_8_mb_is_too_large(tmp_path) -> None:
    nine = tuple(images.ztxt(b"k", b"a" * (1024 * 1024)) for _ in range(9))
    path = tmp_path / "a.png"
    path.write_bytes(images.png(extra=nine))
    with pytest.raises(scan.MetadataTooLarge, match="metadata text expands to more than 8 MB"):
        scan_file(path)
    with pytest.raises(scan.TooLarge):
        scan_all(io.BytesIO(path.read_bytes()))


def test_pixels_are_not_text(tmp_path) -> None:
    path = tmp_path / "a.png"
    path.write_bytes(images.png(40, 4))
    assert scan_file(path) is None and scan_all(io.BytesIO(path.read_bytes())) == []
