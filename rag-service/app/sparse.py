"""Sparse vector kiểu BM25 cho tiếng Việt, không cần thư viện NLP ngoài.

Tiếng Việt viết tách theo âm tiết, từ ghép thường gồm 1–2 âm tiết, nên dùng
unigram + bigram âm tiết để xấp xỉ từ. Mã văn bản (vd. `35-NQ/TW`) giữ nguyên
làm một token riêng để khớp chính xác. Phần IDF do Qdrant tính phía server
(`Modifier.IDF`), ở đây chỉ sinh thành phần tf đã bão hòa theo công thức BM25.
"""

from __future__ import annotations

import re
import unicodedata
import zlib
from collections import Counter

_CODE_RE = re.compile(r"\d+(?:[-/.]\w+)+")
_WORD_RE = re.compile(r"\w+", re.UNICODE)

STOPWORDS = frozenset(
    "là của và các những một có được trong cho với để này khi từ đã sẽ không tại về "
    "thì mà như cũng hay hoặc nên bị do theo đó đây rằng vẫn còn rất".split()
)

# Tham số BM25 (tf bão hòa + chuẩn hóa theo độ dài)
K1 = 1.2
B = 0.75
AVG_DOC_TOKENS = 400.0


def normalize(text: str) -> str:
    return unicodedata.normalize("NFC", text).lower()


def tokenize(text: str) -> list[str]:
    text = normalize(text)
    tokens: list[str] = list(_CODE_RE.findall(text))
    syllables = _WORD_RE.findall(text)
    for syl in syllables:
        if syl not in STOPWORDS:
            tokens.append(syl)
    for a, b in zip(syllables, syllables[1:]):
        if a in STOPWORDS and b in STOPWORDS:
            continue
        tokens.append(f"{a}_{b}")
    return tokens


def _index(token: str) -> int:
    return zlib.crc32(token.encode("utf-8")) & 0xFFFFFFFF


def document_vector(text: str) -> tuple[list[int], list[float]]:
    """Vector sparse cho một chunk: tf BM25 (chưa nhân IDF)."""
    tokens = tokenize(text)
    if not tokens:
        return [], []
    length = len(tokens)
    norm = K1 * (1 - B + B * length / AVG_DOC_TOKENS)
    weights: dict[int, float] = {}
    for token, tf in Counter(tokens).items():
        idx = _index(token)
        weights[idx] = weights.get(idx, 0.0) + tf * (K1 + 1) / (tf + norm)
    return list(weights.keys()), list(weights.values())


def query_vector(text: str) -> tuple[list[int], list[float]]:
    """Vector sparse cho truy vấn: mỗi token duy nhất có trọng số 1."""
    seen: dict[int, float] = {}
    for token in tokenize(text):
        seen[_index(token)] = 1.0
    return list(seen.keys()), list(seen.values())
