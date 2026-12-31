"""Offline model integration. Neither model output nor prompt text is considered telemetry."""
import hashlib
import json
import sys
import tempfile
from pathlib import Path
from urllib.request import Request

from check_site import Edge, opener, until


def query(edge, question, expected):
    fields = {"question": question, "model": "qwen3-local", "history": []}
    request = Request(edge.base + "/chat-stream", json.dumps(fields).encode(), {
        "Origin": edge.base, "Content-Type": "application/json", "X-Edge-Request": "manual"})
    with opener.open(request, timeout=130) as response:
        rows = [json.loads(line) for line in response if line.strip()]
    assert rows[0]["model"] == fields["model"] and rows[-1].get("done")
    assert not any("error" in r for r in rows), [r.get("error") for r in rows if "error" in r]
    deltas = [r["delta"] for r in rows if "delta" in r]
    assert deltas and "".join(deltas).strip()
    ready = [i for i, r in enumerate(rows) if r.get("snapshotReady")]
    assert len(ready) == 1 and ready[0] < next(i for i, r in enumerate(rows) if "delta" in r)
    assert ready[0] == max(i for i, r in enumerate(rows) if "block" in r)
    blocks = [r["block"] for r in rows if "block" in r]
    assert [b["kind"] for b in blocks] == expected, (question, expected, [b["kind"] for b in blocks])
    return {
        "question": question,
        "answer": "".join(deltas).strip(),
        "fragments": len(deltas),
        "snapshot": {b["kind"]: b["data"] for b in blocks},
    }


def run(exe, model):
    with tempfile.TemporaryDirectory(prefix="ob-ui-local-") as tmp:
        edge = Edge(exe, tmp, port=18439, OB_LOCAL_ONLY="1", OB_LAB_SLOT="3",
                    OB_MODEL_DIR=str(Path(model).resolve()))
        result = {"sha256": hashlib.sha256(Path(exe).read_bytes()).hexdigest(), "demo": True}
        try:
            initial = edge.start(["--lab", str(Path(tmp) / "trial")])
            assert initial["demo"] and initial["running"] == 0 and initial["assets"] == 4
            assert {r["endpoint"] for r in initial["rows"]} == {"127.0.0.1:" + str(p) for p in (15631, 15632, 15633)}
            config = edge.post("/chat-model", {"action": "local"})
            assert config["model"] == "qwen3-local"
            result["idle"] = query(edge, "哪些设备异常？", ["Fleet"])
            fleet = result["idle"]["snapshot"]["Fleet"]
            assert fleet["total"] == 4 and fleet["active"] == 0 and fleet["good"] == 0
            result["progress"] = query(edge, "生产进度怎么样？", ["Progress"])
            assert result["progress"]["snapshot"]["Progress"]["rows"] == []
            result["alarms"] = query(edge, "谁在处理报警？", ["Incidents"])
            assert result["alarms"]["snapshot"]["Incidents"]["total"] == 0
            result["replay"] = query(edge, "最近有重新采集吗？", ["Replay", "Fleet"])
            assert result["replay"]["snapshot"]["Replay"]["sampled"] == 0
            edge.select("start")
            until(lambda: edge.post("/edge")["good"] == 17, 10)
            edge.post("/project/lab", {**edge.sign(), "action": "bad"})
            until(lambda: edge.post("/edge")["good"] == 16, 10)
            result["partial"] = query(edge, "哪些设备异常？", ["Fleet"])
            fleet = result["partial"]["snapshot"]["Fleet"]
            assert fleet["total"] == 4 and fleet["active"] == 4 and fleet["good"] == 3
            assert len(fleet["problems"]) == 1 and "密封测试台" in fleet["problems"][0]
            edge.post("/project/lab", {**edge.sign(), "action": "restore"})
            until(lambda: edge.post("/edge")["good"] == 17, 10)
            edge.select("stop")
            return result
        finally:
            edge.close()
            edge.log.close()


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions required")
    record = run(sys.argv[1], sys.argv[2])
    Path(sys.argv[3]).write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: {"parts": item["fragments"], "panels": list(item["snapshot"])}
                      for key, item in record.items() if isinstance(item, dict)}, ensure_ascii=False))
