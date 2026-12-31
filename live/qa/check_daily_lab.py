"""Prove the independent local demo, point-level isolation and recovery."""
import json
import hashlib
import sys
import tempfile
from pathlib import Path
from check_site import Edge, until


def check(exe):
    with tempfile.TemporaryDirectory(prefix="ob-daily-lab-") as tmp:
        edge = Edge(exe, tmp, port=18438, OB_LOCAL_ONLY="1", OB_LAB_SLOT="3")
        args = ["--lab", str(Path(tmp) / "lab")]
        result = {"sha256": hashlib.sha256(Path(exe).read_bytes()).hexdigest(), "local_simulation": True}
        try:
            init = edge.start(args)
            assert init["demo"] and init["running"] == 0 and init["assets"] == 4 and init["points"] == 17
            assert {r["endpoint"] for r in init["rows"]} == {f"127.0.0.1:{p}" for p in (15631, 15632, 15633)}
            def current():
                return edge.post("/edge", {"daily": True})
            def snapshot(n):
                d = current()
                return d if d["good"] == n else None
            def inject(action):
                return edge.post("/project/lab", {**edge.sign(), "action": action})
            edge.select("start")
            until(lambda: snapshot(17))
            until(lambda: all(r["window_health"]["count"] >= 2 for r in current()["rows"]))
            result["available"] = 17
            inject("bad")
            bad = until(lambda: snapshot(16))
            r = bad["rows"][4]
            assert r["state"] == "partial" and r["latest"]["values"][1] is None
            assert r["latest"]["quality"][1] == "out_of_range"
            result["out_of_range"] = bad["good"]
            inject("restore")
            until(lambda: snapshot(17))
            inject("drop")
            offline = until(lambda: snapshot(14))
            assert offline["rows"][4]["latest"] is None and offline["rows"][4]["state"] == "offline"
            result["after_disconnect"] = offline["good"]
            inject("restore")
            recovered = until(lambda: snapshot(17), 18, "fresh recovery")
            assert recovered["rows"][4]["window_health"]["invalid"] >= 1
            result["after_reconnect"] = recovered["good"]
            inject("clock")
            outdated = until(lambda: snapshot(13))
            points = outdated["rows"][5]
            assert points["ok"] == 0
            assert not points["latest"] or all(v is None for v in points["latest"]["values"])
            result["expired_source"] = outdated["good"]
            inject("restore")
            result["after_restore"] = until(lambda: snapshot(17), 12)["good"]
            edge.select("stop")
            assert all(not r["latest"] and not r["checks"] for r in current()["rows"])
            edge.post("/flush")
            end = current()["storage"]
            result["missed"] = end["missed"]
            assert result["missed"] == 0
            return result
        finally:
            edge.close()
            edge.log.close()


if __name__ == "__main__":
    record = check(sys.argv[1])
    if len(sys.argv) == 3:
        Path(sys.argv[2]).write_text(json.dumps(record, indent=2) + "\n", "utf-8")
    print(json.dumps(record))
