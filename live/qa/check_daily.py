"""Loopback verification of current readings and recorded operator comparisons."""
import json
import sys
import threading
import tempfile
from pathlib import Path
from check_site import Edge, until
from check_limits import app
from lab import HOST, Lab, TCP, Modbus


def run(exe):
    lab = Lab()
    with TCP((HOST, 0), Modbus) as srv, tempfile.TemporaryDirectory(prefix="ob-daily-") as tmp:
        srv.lab = lab
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        edge = Edge(exe, tmp, port=18434, OB_LOCAL_ONLY="1", OB_SITE_DIR=str(Path(tmp) / "site"))
        try:
            cfg = app([srv], 2, 200, 2)
            cfg["connections"][0].update(route="gateway", max_reads_per_sec=20)
            file = Path(tmp) / "local.json"
            file.write_text(json.dumps(cfg, ensure_ascii=False), "utf-8")
            args = ["--config", str(file)]
            edge.start(args)
            def summary():
                return edge.post("/edge", {"daily": True})
            def first():
                return summary()["rows"][0]
            def freeze():
                return edge.post("/project/freeze", {**edge.sign(), "channel": 0, "point": 0,
                                                      "fingerprint": first()["fingerprint"]})
            def witness(sample, expected):
                return edge.post("/project/witness", {**edge.sign(), "freeze": sample["freeze"],
                    "kind": "normal", "unit": "mm", "reference": "本机标尺", "witness": "演示观察员",
                    "tolerance": 0, "expected": expected})["record"]
            assert first()["latest"] is None and first()["checks"] == {}
            edge.select("start")
            until(lambda: summary()["good"] == 4 and first()["window_health"]["count"] >= 3)
            row = first()
            assert row["latest"]["values"] == [301, 100] and row["latest"]["quality"] == ["good"] * 2
            assert row["has_points"] and row["checks"] == {} and row["display_name"] == "台架0"
            assert not any(k in row for k in ["events", "last_good", "wire", "parsed"])
            old = freeze()
            assert old["value"] == 301 and witness(old, 301)["verified"]
            assert first()["checks"]["0"]["verified"] and "演示观察员" not in str(summary())
            assert not summary()["rows"][1]["checks"]
            earlier = freeze()
            until(lambda: first()["seq"] > earlier["seq"])
            diff = freeze()
            assert witness(diff, 310)["verified"] is False
            assert not first()["checks"]["0"]["verified"]
            assert witness(earlier, 301)["verified"] and not first()["checks"]["0"]["verified"]
            lab.disconnected = True
            until(lambda: first()["state"] == "offline")
            assert first()["latest"] is None and summary()["good"] < 4
            lab.disconnected = False
            until(lambda: summary()["good"] == 4)
            assert first()["window_health"]["invalid"] > 0
            stale = freeze()
            edge.select("stop")
            assert first()["latest"] is None and not first()["checks"]
            edge.select("start")
            until(lambda: summary()["good"] == 4)
            assert first()["generation"] != stale["epoch"]
            assert witness(stale, 301)["verified"] and not first()["checks"]
            assert edge.post("/project/evidence")["total"] == 4
            edge.select("stop")
            edge.close()
            edge.start(args)
            assert not first()["checks"] and first()["latest"] is None
            assert edge.post("/project/evidence")["total"] == 4
            assert lab.violations == 0
            return dict(points=4, devices=2, reference=301, mismatch=310, logged=4, offline_hidden=True,
                        older_sample_ignored=True, restart_cleared_status=True, historical_records_retained=True,
                        write_requests=lab.violations)
        finally:
            edge.close()
            edge.log.close()
            srv.shutdown()


if __name__ == "__main__":
    result = run(sys.argv[1])
    if len(sys.argv) > 2:
        Path(sys.argv[2]).write_text(json.dumps(result, indent=2) + "\n", "utf-8")
    print(json.dumps(result))
