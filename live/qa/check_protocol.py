"""Offline import, replay, field collection and recovery with isolated loopback peers.

python check_protocol.py path/to/OrangeBee.exe report.json [unused-lab-slot|ephemeral]
No external plant, live project, writable device or model service is required.
"""
import base64
import csv
import hashlib
import io
import json
import math
import socket
import socketserver
import sys
import tempfile
import threading
import time
import zipfile
from copy import deepcopy
from pathlib import Path

from check_site import Edge, ms

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


def fake_docx(macro=False):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        cells = "".join("<w:tr>" + "".join(
            f"<w:tc><w:p><w:r><w:t>{word}</w:t></w:r></w:p></w:tc>" for word in row
        ) + "</w:tr>" for row in [["名称", "地址"], ["流量", "200"]])
        z.writestr("word/document.xml", '<w:document xmlns:w="urn:word"><w:body>'
                   '<w:p><w:r><w:t>Modbus RTU</w:t></w:r></w:p><w:tbl>' + cells +
                   '</w:tbl></w:body></w:document>')
        if macro:
            z.writestr("word/vbaProject.bin", b"not executable")
    return buf.getvalue()


def template():
    return dict(schema="orangebee.edge/v2", project_id="protocol-lab", revision=1,
                assets=[], connections=[], groups=[])


def add(cfg, key, protocol, spec, target=None):
    sid = "src-" + key
    cfg["assets"].append(dict(id=key, name=key))
    cfg["connections"].append(dict(id=sid, protocol=protocol, route="direct" if target else "sample",
                                   endpoint=target or "sample://" + sid))
    cfg["groups"].append(dict(id="g-" + key, asset_id=key, connection_id=sid, period_ms=500, **spec))


def verify(edge, report, output):
    post = edge.post

    def passed(check, **data):
        report["checks"].append(dict(case=check, **data))
        print("PASS", check, flush=True)

    def read_file(fmt, data, negative=False, sheet=0):
        return post("/project/protocol-file", {"format": fmt, "sheet": sheet,
                    "data": base64.b64encode(data).decode("ascii")}, negative=negative)

    def debug(body, **kw):
        return post("/project/protocol-test", body, **kw)

    before = edge.start()
    assert before["mode"] == "site" and not before["rows"]
    cfg = template()
    doc = read_file("docx", fake_docx())
    assert "名称\t地址" in doc["text"] and "流量\t200" in doc["text"]
    assert "宏" in read_file("docx", fake_docx(True), True)["error"]
    for encoding in ("utf8", "gb18030", "utf-16"):
        assert read_file("txt", "数字压力仪".encode(encoding))["text"] == "数字压力仪"
    read_file("exe", b"ignore me", True)
    read_file("xlsx", b"invalid", True)
    read_file("txt", b"broken\x00file", True)
    xlsx = read_file("xlsx", (EXAMPLES / "registers.xlsx").read_bytes())
    assert "流量" in xlsx["text"] and "00004130" in xlsx["text"]
    data = (EXAMPLES / "registers.csv").read_bytes()
    doc = read_file("csv", data)
    assert hashlib.sha256(data).hexdigest() == doc["digest"]
    passed("bounded_upload_text_word_excel_no_macros", sheets=xlsx["sheets"])

    rows = list(csv.reader(io.StringIO(doc["text"])))
    manual = "\n".join("\t".join(r) for r in rows if r)
    body = dict(manual=manual, document="registers.csv", addressing="reference", upload=True,
                function=3, lines=[2, 3, 4])
    proposed = post("/project/propose", body)
    assert [r["point"]["offset"] for r in proposed["rows"]] == [200, 203, 205], proposed
    assert not any(r["invalid"] for r in proposed["rows"])
    hex_table = manual.replace("寄存器地址", "地址（HEX）").replace("40201", "00C8").replace("40204", "00CB").replace("40206", "00CD")
    signalled = post("/project/propose", dict(body, manual=hex_table, addressing="offset"))
    assert [r["point"]["offset"] for r in signalled["rows"]] == [200, 203, 205]
    bad = post("/project/propose", dict(body, manual=manual.replace("0.001", "xx")))
    assert bad["rows"][0]["invalid"] == ["tolerance"]
    post("/project/propose", dict(body, lines=[2, 2, 4]), negative=True)
    points = [r["point"] for r in proposed["rows"]]
    regs = dict(station=1, function=3, points=points)
    args = dict(protocol="modbus-tcp", station=1, function=3,
                rows=[dict(point={k: v for k, v in p.items() if k != "origin"},
                           **p["origin"]["example"]) for p in points])
    tcp = debug(dict(args, trial=True))
    assert all(t["status"] == "passed" and t["loopback"] for t in tcp["rows"])
    assert [t["decoded"] for t in tcp["rows"]] == [12.34, 11, 0]
    rtu = debug(dict(args, protocol="modbus-rtu"))
    assert all("错误 CRC" in t["rejected"] for t in rtu["rows"])
    debug(dict(args, function=6), negative=True)
    debug(dict(args, station=0), negative=True)
    debug(dict(args, protocol="modbus-rtu", trial=True), negative=True)
    exchange = dict(request="00 0A 00 00 00 06 01 03 00 C8 00 07",
                    response="00 0A 00 00 00 11 01 03 0E 04 D2 00 00 00 00 00 00 41 30 00 00 00 00")
    mapped = debug(dict(args, capture=exchange))
    assert [r["raw"] for r in mapped["matches"]] == ["04 D2", "00 00 41 30", "00 00 00 00"]
    debug(dict(args, capture=dict(exchange, response=exchange["response"][:-3])), negative=True)
    passed("read_only_modbus_loopback_capture_rtu_crc", readings=[t["decoded"] for t in tcp["rows"]])

    spec = dict(json.loads((EXAMPLES / "fastener.json").read_text("utf8")), protocol="tcp-frame")
    proof = debug(dict(spec, trial=True))
    profile = proof["profile"]
    assert proof["loopback"] and len(proof["checks"]) == 3 and len(proof["rows"]) == 6
    assert profile["points"][0]["order"] == "LE"
    last = proof["rows"][-1]["raw"]
    assert debug(dict(spec, additional=last))["additional"]["values"] == proof["rows"][-1]["values"]
    debug(dict(spec, additional=last[:-2] + "02"), negative=True)
    bad = debug(dict(json.loads((EXAMPLES / "bad-holdout.json").read_text("utf8")),
                     protocol="tcp-frame"), negative=True)
    assert "独立验收" in bad["error"]
    assert not post("/edge")["rows"] and post("/edge")["digest"] == before["digest"]
    passed("frame_holdout_reject_corruption_no_project_mutation",
           frames=len(proof["rows"]), fields=len(profile["points"]), checks=len(proof["checks"]))
    (output.parent / (output.stem + "-driver.rs")).write_text(proof["source"], encoding="utf8")
    framed = dict(frame=dict(document="fastener.json", samples=spec["samples"],
                              **{k: profile[k] for k in ("size", "header", "checksum")}),
                  points=[dict(t, id=f"f{i}", semantic="state" if t["type"] == "bool" else "gauge")
                          for i, t in enumerate(profile["points"])])


    # Passive stream device. Send a split frame, a checksum error, then a
    # different valid frame. A single received byte from the collector fails QA.
    first = bytes.fromhex(proof["rows"][0]["raw"])
    final = bytes.fromhex(last)
    sent = []
    incoming = []
    state = {"data": first}

    class Sender(socketserver.BaseRequestHandler):
        def handle(self):
            data = state["data"]
            sent.append(data)
            self.request.sendall(data[:2])
            time.sleep(.012)
            self.request.sendall(data[2:])
            self.request.shutdown(socket.SHUT_WR)
            self.request.settimeout(.3)
            try:
                message = self.request.recv(16)
                if message:
                    incoming.append(message)
            except (ConnectionError, TimeoutError):
                pass

    with socketserver.TCPServer(("127.0.0.1", 0), Sender) as server:
        target = "127.0.0.1:" + str(server.server_address[1])
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            add(cfg, "tightener", "tcp-frame", framed, target)
            bad = deepcopy(cfg)
            bad["groups"][0]["frame"]["samples"] = spec["samples"].replace("36.8", "46.8")
            post("/project/preview", {"config": bad}, negative=True)
            simulated = template()
            add(simulated, "replay", "tcp-frame", framed)
            reject = post("/project/preview", {"config": simulated}, negative=True)
            assert "现场" in reject["error"]
            deployed = edge.deploy(cfg)
            assert not deployed["running"] and not sent
            edge.select("start", ["g-tightener"])
            row = edge.wait(0, lambda r: r["state"] == "online" and r["latest"])
            a = row["latest"]
            assert math.isclose(a["values"][0], 32.4) and a["values"][1:] == [86, 1], a
            assert a["raw"][0] == "44 01" and all(q == "good" for q in a["quality"]), a
            state["data"] = first[:-1] + bytes([first[-1] ^ 1])
            bad = edge.wait(0, lambda r: r["error"] and r["latest"] is None)
            assert "校验" in bad["error"] or "XOR" in bad["error"], bad["error"]
            state["data"] = final
            b = edge.wait(0, lambda r: r["state"] == "online" and r["latest"]
                          and r["latest"]["values"][1] == 142, 15)["latest"]
            assert math.isclose(b["values"][0], 36.8) and b["values"][2] == 1
            edge.select("stop")
            assert not incoming and len(sent) >= 3
            assert not edge.row(0)["latest"]
            assert edge.history(0)["rows"]
            passed("tcp_field_split_bytes_bad_checksum_hidden_recovery_zero_commands",
                   before=a["values"], after=b["values"], connections=len(sent), written_bytes=0)
            edge.close()
            restarted = edge.start()
            assert not restarted["running"] and restarted["points"] == 3
            assert edge.history(0)["rows"] and not incoming
            passed("field_history_and_no_unconfirmed_restart")
            edge.close()
        finally:
            server.shutdown()
            thread.join(3)

    args = ["--lab", str(edge.root / "sim")]
    base = edge.start(args)
    assert base["demo"] and not base["running"]
    active = post("/project/current")["config"]
    active["revision"] += 1
    add(active, "tcp", "modbus-tcp", regs)
    add(active, "rtu", "modbus-rtu", regs)
    add(active, "feed", "tcp-frame", framed)
    post("/project/preview", {"config": active}, negative=True)
    for point in points:
        point["origin"]["reviewed"] = True
    bad = deepcopy(active)
    del bad["groups"][-2]["points"][0]["origin"]["example"]
    post("/project/preview", {"config": bad}, negative=True)
    bad = deepcopy(active)
    bad["groups"][-3]["points"][0]["origin"]["example"]["expected"] = 55
    post("/project/preview", {"config": bad}, negative=True)
    current = edge.deploy(active)
    assert current["points"] == base["points"] + 9 and not current["running"]
    groups = ["g-tcp", "g-rtu", "g-feed"]
    edge.select("start", groups)
    for i, key in enumerate(groups):
        n = next(j for j, row in enumerate(current["rows"]) if row["group_id"] == key)
        r = edge.wait(n, lambda t: t["state"] == "online" and t["latest"])
        assert r["endpoint"].startswith("sample://")
        assert r["latest"]["quality"] == ["good"] * 3
        if i < 2:
            assert r["latest"]["values"] == [12.34, 11, 0]
        else:
            assert r["latest"]["values"] in [t["values"] for t in proof["rows"]]
    assert post("/edge")["running"] == 3
    edge.select("stop", groups)
    assert not post("/edge")["running"]
    edge.close()
    resumed = edge.start(args)
    assert not resumed["running"] and resumed["points"] == current["points"]
    restored = edge.deploy(restore=base["revision"])
    assert restored["points"] == base["points"] and not restored["running"]
    assert len(restored["rows"]) == len(base["rows"]) and restored["revision"] > current["revision"]
    passed("append_sim_only_review_raw_recheck_stop_restart_rollback",
           before=base["points"], during=current["points"], after=restored["points"])
    edge.close()


def main():
    exe = Path(sys.argv[1]).resolve(strict=True)
    out = Path(sys.argv[2]).resolve()
    slot = sys.argv[3] if len(sys.argv) > 3 else "3"
    assert slot in ("0","1","2","3","4","ephemeral")
    report = dict(ok=False, begin=ms(), sha256=hashlib.sha256(exe.read_bytes()).hexdigest(), checks=[])
    with tempfile.TemporaryDirectory(prefix="ob-protocol-") as folder:
        edge = Edge(exe, folder, 17495, OB_LOCAL_ONLY="1", OB_LAB_SLOT=str(slot))
        try:
            verify(edge, report, out)
            report["ok"] = True
        finally:
            edge.close(crash=True)
            edge.log.close()
            report["end"] = ms()
            out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf8")


if __name__ == "__main__":
    main()
