from app.retrieval import cosine, rrf_fuse
from app.sparse import document_vector, query_vector, tokenize


def test_tokenize_keeps_legal_code_and_bigrams():
    toks = tokenize("Nghị quyết 35-NQ/TW về bảo vệ nền tảng tư tưởng")
    assert "35-nq/tw" in toks
    assert "bảo_vệ" in toks
    assert "nền_tảng" in toks
    assert "về" not in toks  # stopword


def test_document_vector_bm25_saturation():
    idx1, val1 = document_vector("tư tưởng " * 1)
    idx2, val2 = document_vector("tư tưởng " * 20)
    w1 = dict(zip(idx1, val1))
    w2 = dict(zip(idx2, val2))
    key = next(iter(w1))
    assert w2[key] < w1[key] * 4  # tf bão hòa, không tăng tuyến tính


def test_query_vector_unique_tokens():
    idx, val = query_vector("đảng đảng đảng lãnh đạo")
    assert len(idx) == len(set(idx))
    assert set(val) == {1.0}


def test_sparse_overlap_between_related_texts():
    q, _ = query_vector("Nghị quyết 35")
    d, _ = document_vector("Nghị quyết 35-NQ/TW của Bộ Chính trị")
    d2, _ = document_vector("Hướng dẫn nấu phở bò Hà Nội")
    assert set(q) & set(d)
    assert not set(q) & set(d2)


def test_rrf_prefers_items_ranked_high_in_both_lists():
    scores = rrf_fuse([["a", "b", "c"], ["c", "a", "d"]], k=60)
    ranked = sorted(scores, key=scores.get, reverse=True)
    assert ranked[:2] == ["a", "c"]
    assert set(ranked) == {"a", "b", "c", "d"}


def test_cosine():
    assert abs(cosine([1, 0], [1, 0]) - 1.0) < 1e-9
    assert abs(cosine([1, 0], [0, 1])) < 1e-9
    assert cosine([0, 0], [1, 1]) == 0.0
