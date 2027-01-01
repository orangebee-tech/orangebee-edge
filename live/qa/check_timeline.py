"""Exercise the UI's write, retention and history APIs against a disposable loopback lab."""
from collections import defaultdict
from pathlib import Path
import hashlib
import json
import math
import sys
import tempfile

from check_site import Edge, until, ms


def pages(post, query, page_size=7):
    req = dict(query, take=page_size)
    result = []
    while True:
        page = post("/project/series", req)
        assert page["bucket_ms"] == req.get("bucket_ms", 0)
        assert page["since"] == query["since"] and page["until"] == query["until"]
        assert page["tag"] == req["tag"] and not page["aged_out"]
        assert not page["rejected"] and not page["missed"]
        if result:
            assert page["watermark"] == result[0]["watermark"]
            assert page["floor"] == result[0]["floor"]
            if page["more"]:
                assert page["before"] < req["before"]
        result.append(page)
        if not page["more"]:
            return result
        assert len(result) < 100
        req.update({key: page[key] for key in ("before", "watermark", "floor")})


def sample_rows(pages_read):
    rows = [r for page in pages_read for r in page["rows"]]
    keys = [r["id"] for r in rows]
    assert sorted(set(keys), reverse=True) == keys
    assert all(0 < key <= pages_read[0]["watermark"] for key in keys)
    return rows


def compare_windows(raw, reports):
    expect = defaultdict(list)
    for r in raw:
        key = (r["time"] // 1000, r["profile"], r["revision"], r["group"], r["unit"])
        expect[key].append(r)
    actual = defaultdict(list)
    for page in reports:
        assert not page["rows"]
        for r in page["buckets"]:
            key = (r["time"] // 1000, r["profile"], r["revision"], r["group"], r["unit"])
            assert r["time"] == max(key[0] * 1000, page["since"])
            assert r["until"] == min((key[0] + 1) * 1000, page["until"])
            actual[key].append(r)
    assert set(expect) == set(actual)
    for key, matches in expect.items():
        parts = actual[key]
        valid = [r["value"] for r in matches if r["quality"] == "good"]
        assert len(matches) == sum(w["total"] for w in parts)
        assert len(valid) == sum(w["valid"] for w in parts)
        if valid:
            good = [w for w in parts if w["valid"]]
            assert min(valid) == min(w["min"] for w in good)
            assert max(valid) == max(w["max"] for w in good)
            assert math.isclose(math.fsum(valid), math.fsum(w["mean"] * w["valid"] for w in good),
                                abs_tol=1e-9, rel_tol=1e-12)
    return len(expect)


def test(edge, report):
    root = str(edge.root / "test-line")
    args = ["--lab", root]
    post = edge.post
    state = edge.start(args)
    assert state["demo"] and state["mode"] == "site"
    assert len({r["asset_id"] for r in state["rows"]}) == 4
    assert sum(r["points"] for r in state["rows"]) == 17
    initial = post("/storage")
    assert initial["mode"] == "local" and initial["database"] == "local.redb"
    assert initial["policy"]["current"]["hours"] == 24
    assert initial["policy"]["current"]["encoding"] == "journal"
    row = state["rows"][0]
    spec = post("/catalog")["rows"][row["channel"]]["device"]
    point = spec["points"][0]
    assert point["id"] and point["name"]
    query = dict(channel=row["channel"], fingerprint=row["fingerprint"], tag=point["id"],
                 since=ms()-10000, until=ms()+120000)
    edge.select("start")
    until(lambda: edge.row(0)["seq"] >= 14, 8, "read-only samples")
    before = post("/storage")
    assert before["cursor"]["journal"] > 0 and before["flow"]["committed"] > 0
    first = post("/project/series", dict(query, take=3))
    assert len(first["rows"]) == 3 and first["more"]
    until(lambda: post("/storage")["cursor"]["last"] > first["watermark"] + 4, 4, "new writes")
    pinned = dict(query, watermark=first["watermark"], floor=first["floor"])
    raw = sample_rows(pages(post, pinned, 3))
    assert raw[:3] == first["rows"] and len(raw) >= 10
    assert all(r["quality"] == "good" and math.isfinite(r["value"]) for r in raw)
    assert all(r["name"] == point["name"] and r["unit"] == point["unit"] for r in raw)
    # A point at the right boundary never leaks into the preceding range.
    cut = raw[len(raw) // 2]["time"]
    left = sample_rows(pages(post, dict(pinned, until=cut)))
    right = sample_rows(pages(post, dict(pinned, since=cut)))
    assert sorted(left + right, key=lambda r: -r["id"]) == raw
    assert all(r["time"] < cut for r in left) and any(r["time"] == cut for r in right)
    slices = pages(post, dict(pinned, bucket_ms=1000), 1)
    groups = compare_windows(raw, slices)
    for invalid in ({"tag":"unknown-tag"}, {"fingerprint":"out-of-date"},
                    {"bucket_ms":123}, {"since":query["until"]}, {"since":0}):
        post("/project/series", dict(query, **invalid), negative=True)
    edge.select("stop")
    until(lambda: post("/storage")["flow"]["queued"] == 0, 6, "drained queue")
    post("/flush")
    sealed = post("/storage")
    assert sealed["cursor"]["blocks"] > 0 and not sealed["flow"]["failed"]
    assert sample_rows(pages(post, pinned, 5)) == raw
    assert compare_windows(raw, pages(post, dict(pinned, bucket_ms=1000), 1000)) == groups
    report.update(assets=4, points=17, tag=point["id"], watermark=first["watermark"],
                  raw_checked=len(raw), second_windows=groups, partial_window_pages=len(slices),
                  sealed_blocks=sealed["cursor"]["blocks"], checked_half_open_interval=True)
    policy = sealed["policy"]
    data = {key:sealed["cursor"][key] for key in ("edge","active_since","local_only")}
    data.update(revision=policy["revision"], confirmed=True, changes={"hours":48,"encoding":"packed"})
    for change in ({"confirmed":False}, {"changes":{"hours":1}}, {"changes":{"seconds":60}},
                   {"changes":{"hours":0}}, {"edge":"different"}, {"active_since":0}):
        post("/storage-policy", dict(data, **change), negative=True)
    assert post("/storage-policy", data)["ok"]
    post("/storage-policy", data, negative=True)
    pending = post("/storage")["policy"]
    assert pending["pending"] and pending["current"] == policy["current"]
    assert pending["next"]["hours"] == 48 and pending["next"]["encoding"] == "packed"
    edge.close()
    restarted = edge.start(args)
    current = post("/storage")["policy"]
    assert current["current"] == pending["next"] and not current["pending"]
    assert not any(r["running"] for r in restarted["rows"])
    row = next(r for r in restarted["rows"] if r["group_id"] == row["group_id"])
    pinned.update(channel=row["channel"], fingerprint=row["fingerprint"])
    recovered = sample_rows(pages(post, pinned, 4))
    assert recovered == raw
    edge.select("start")
    until(lambda: edge.row(row["channel"])["seq"] >= 7, 6, "packed data")
    edge.select("stop")
    until(lambda: post("/storage")["flow"]["committed"] >= 5, 6, "packed commit")
    packed = post("/storage")
    assert packed["cursor"]["journal"] == 0 and packed["cursor"]["blocks"] > sealed["cursor"]["blocks"]
    assert packed["flow"]["failed"] == 0 and not packed["missed"]
    assert sample_rows(pages(post, pinned, 4)) == raw
    all_rows = sample_rows(pages(post, dict(query, fingerprint=row["fingerprint"]), 100))
    assert len(all_rows) > len(raw) and all_rows[0]["id"] > pinned["watermark"]
    report.update(restarted_exact_match=True, policy_version=current["revision"],
                  packed_commits=packed["flow"]["committed"], missed=packed["missed"],
                  query_after_restart=len(all_rows), ok=True)


if __name__ == "__main__":
    exe = Path(sys.argv[1]).resolve()
    report = {"binary_sha256": hashlib.sha256(exe.read_bytes()).hexdigest(), "ok":False}
    with tempfile.TemporaryDirectory(prefix="ob-timeline-") as tmp:
        edge = Edge(exe, tmp, 17461, OB_LAB_SLOT="ephemeral", OB_LOCAL_ONLY="1", OB_EDGE_ID="timeline")
        edge.env["OB_BLOCK_SECONDS"] = "3600"
        try:
            test(edge, report)
        finally:
            try:
                edge.close()
            finally:
                edge.log.close()
                if len(sys.argv) > 2:
                    Path(sys.argv[2]).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps(report, ensure_ascii=False))
