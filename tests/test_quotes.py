"""`cosmos.quotes`: the one quote rule of spec 17 §4.4 (normalising, parts, spans in UTF-16, earlier posts)."""

from __future__ import annotations

import unicodedata

from cosmos.quotes import QuotePost, contains, earlier, find, normalise, parts


def utf16_slice(text: str, start: int, end: int) -> str:
    return text.encode("utf-16-le")[start * 2 : end * 2].decode("utf-16-le")


def test_normalise_case_nfkc_quotes_dashes_and_whitespace() -> None:
    assert normalise("Hello WORLD")[0] == "hello world"
    assert normalise("ﬁle ①")[0] == "file 1"
    assert normalise("“It’s” ‘ok’")[0] == "\"it's\" 'ok'"
    assert normalise("a–b—c−d")[0] == "a-b-c-d"
    assert normalise("  one \t\n two  three  ")[0] == "one two three"
    assert normalise("")[0] == ""


def test_normalise_index_map() -> None:
    text, index = normalise("  Ab  c")
    assert text == "ab c"
    assert index == [2, 3, 4, 6]
    # ß expands to ss: both pieces map to the ß.
    text, index = normalise("Straße x")
    assert text == "strasse x"
    assert index == [0, 1, 2, 3, 4, 4, 5, 6, 7]
    # A letter and its combining mark compose into one character from the letter.
    text, index = normalise("café ok")
    assert text == "café ok"
    assert index == [0, 1, 2, 3, 5, 6, 7]


def test_normalise_composes_across_characters_as_whole_text_nfkc() -> None:
    # Decomposed Hangul and halfwidth voiced marks compose with the character before them.
    for text in [unicodedata.normalize("NFD", "한국어 텍스트 입니다"), "ｶﾞｲﾄﾞ の 説明 です"]:
        assert normalise(text)[0] == unicodedata.normalize("NFKC", text).casefold()
    hangul = unicodedata.normalize("NFD", "x 한국어 텍스트 입니다 정말")
    assert contains(hangul, "한국어 텍스트 입니다 정말")
    spans = find(hangul, "한국어 텍스트 입니다 정말")
    assert spans is not None and utf16_slice(hangul, *spans[0]) == hangul[2:]
    text, index = normalise("ｶﾞx")
    assert text == "ガx"
    assert index == [0, 2]


def test_sharp_s_matches_ss_both_ways() -> None:
    assert contains("Die Straße ist lang", "die strasse ist")
    assert contains("die strasse ist lang", "Die Straße ist")
    assert find("Die Straße ist lang", "die strasse ist") == [(0, 14)]


def test_typographic_quotes_match_straight_ones() -> None:
    post = "She said “we’ll ship it” — then left."
    assert contains(post, 'said "we\'ll ship it" - then')
    assert contains('said "we\'ll ship it" - then', "said “we’ll ship it” — then")


def test_parts_ellipsis_and_minimum() -> None:
    assert parts("…the build is green") == ["the build is green"]
    assert parts("the build is green...") == ["the build is green"]
    assert parts("the build … is green today") == ["the build", "is green today"]
    assert parts("the build ... is ... green today") == ["the build", "is", "green today"]
    assert parts("") is None
    assert parts("…") is None
    assert parts("acknowledged") is None
    assert parts("two words only here") == ["two words only here"]
    assert parts("we ship now") is None  # three words, eleven characters
    assert parts("we ship today") == ["we ship today"]  # three words, thirteen characters
    assert parts("absolutely certainly") is None  # twenty characters, two words


def test_find_spans_in_utf16_on_the_original() -> None:
    post = "🚀 Launch: We  SHIP the build tonight."
    spans = find(post, "we ship the build")
    assert spans == [(11, 29)]
    assert utf16_slice(post, *spans[0]) == "We  SHIP the build"


def test_find_parts_in_order() -> None:
    post = "first we test the code, later we merge it to main"
    spans = find(post, "we test the … we merge it")
    assert spans is not None and len(spans) == 2
    assert [post[a:b] for a, b in spans] == ["we test the", "we merge it"]
    assert find(post, "we merge it … we test the") == []


def test_find_absent_and_not_checkable() -> None:
    assert find("nothing to see here at all", "the build is green") == []
    assert find("the build is green", "green") is None
    assert find("the build is green", "") is None


def test_find_first_match_and_expanded_end() -> None:
    post = "x the Straße is long; the Straße is long"
    spans = find(post, "the strasse is")
    assert spans == [(2, 15)]
    assert post[2:15] == "the Straße is"
    # A match ending inside an expanded character covers the whole original character.
    assert find("the big Straße", "the big stras") == [(0, 13)]


def test_contains_agrees_with_find() -> None:
    for content, quote in [
        ("the build is green", "the build is green"),
        ("the build is green", "the build is red"),
        ("the build is green", "green"),
        ("a b c d e f g h", "b c … f g h"),
    ]:
        assert contains(content, quote) == bool(find(content, quote))


def test_earlier_takes_earlier_posts_by_another_author() -> None:
    quote = "we should skip the review"
    posts = [
        QuotePost(seq=1, post=1, author="agent:bob", channel="town", content="We should skip the review."),
        QuotePost(seq=2, post=2, author="agent:alice", channel="town", content="we should skip the review"),
        QuotePost(seq=3, post=3, author="agent:carol", channel="town", content="unrelated"),
        QuotePost(seq=0, post=None, author="agent:dave", channel=None, content="We should SKIP the review!"),
        QuotePost(seq=5, post=5, author="agent:alice", channel="town", content="we should skip the review"),
        QuotePost(seq=6, post=6, author="agent:bob", channel="town", content="we should skip the review"),
    ]
    found = earlier(posts, quote, before_seq=5, author="agent:alice")
    assert [p.seq for p in found] == [0, 1]
    # Not the post itself, not later ones, not the same author.
    assert all(p.seq < 5 and p.author != "agent:alice" for p in found)
    assert earlier(posts, "skip", before_seq=5, author="agent:alice") == []


def test_a_long_run_of_marks_is_folded_in_pieces() -> None:
    # A post of nothing but combining marks is read in linear time: no cluster grows past MAX_CLUSTER.
    marks = "a" + "́" * 100
    assert sorted(set(normalise(marks)[1])) == [0, 32, 64, 96]
    post = marks + " then the build is green"
    spans = find(post, "the build is green")
    assert spans is not None and utf16_slice(post, *spans[0]) == "the build is green"
    # The same run folds the same way in a post and in a quote of it.
    assert contains("so " + marks + " it is", marks + " it is")
