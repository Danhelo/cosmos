"""The content scanner shared by the CLI and the server (cosmos.scan)."""

from __future__ import annotations

import pytest

from cosmos.scan import scan_text, secret_like_name

KEY = "0123456789abcdefABCDEF0123456789"


@pytest.mark.parametrize(
    ("text", "label"),
    [
        (f"OPENROUTER_API_KEY=sk-or-v1-{KEY}", "sk-or-v1-"),
        (f"key: sk-ant-api03-{KEY}", "sk-ant-"),
        (f'"sk-proj-{KEY}"', "sk-…"),
        ("AKIAABCDEFGHIJKLMNOP", "AKIA…"),
        (f"ghp_{KEY}", "ghp_"),
        (f"gho_{KEY}", "gho_/ghs_/ghu_/ghr_"),
        (f"token hf_{KEY}", "hf_"),
        ("-----BEGIN OPENSSH PRIVATE KEY-----", "PRIVATE KEY"),
        ("Authorization: Bearer coa_" + "k3" * 20, "coa_"),
        ('{"refresh_token": "cor_' + "9z" * 20 + '"}', "cor_"),
        ("Authorization: Bearer cosa_ab12cd34_" + "x7" * 16, "cosa_"),
        ("signed with cosw_" + "q4" * 20, "cosw_"),
    ],
)
def test_finds_each_pattern(text: str, label: str) -> None:
    assert scan_text(text) == label
    assert scan_text(text.encode()) == label


@pytest.mark.parametrize(
    "text",
    [
        f"run the task-{KEY} again",  # 'sk-' inside a word
        f"ask-or-v1-{KEY}",
        f"brush_{KEY}",
        f"tchf_{KEY}",
        "the risk-averse reviewer",
        "tacoa_" + "k3" * 20,  # 'coa_' inside a word
        "coa_" + "k3" * 19,  # too short for a cosmos token
        "cor_ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMN",  # cosmos tokens are lower case
        "cosa_ab12cd34",  # an agent token's prefix alone, as the Agents page lists it
        "mycosa_ab12cd34_" + "x7" * 16,  # 'cosa_' inside a word
        "",
    ],
)
def test_ignores_lookalikes(text: str) -> None:
    assert scan_text(text) is None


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
