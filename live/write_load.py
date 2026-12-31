"""Isolated OrangeBee release load tests. Python 3.10+, standard library only."""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess as sp
import tempfile
import time

HERE = Path(__file__).resolve().parent
TEST = "archive::load_test::run"
DEFAULT = ["1000:4:6", "5000:4:6", "10000:4:6", "20000:4:6", "50000:4:6",
           "100000:4:6", "31250:32:6", "10000:4:6:burst"]


def test_binary():
    cmd = ["cargo", "test", "--release", "--locked", "--no-run", "--message-format=json"]
    for line in sp.check_output(cmd, cwd=HERE, text=True, encoding="utf8").splitlines():
        msg = json.loads(line)
        if msg.get("executable") and msg["profile"]["test"] and msg["target"]["name"] == "orangebee-live":
            return Path(msg["executable"])
    raise RuntimeError("Release test binary unavailable")


def wait_cloud(port, token, proc):
    for _ in range(100):
        if proc.poll() is not None:
            raise RuntimeError("Receiver stopped before test")
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
        try:
            conn.request("GET", "/v1/head", headers={"Authorization": "Bearer " + token,
                                                    "X-Edge-Id": "load-test"})
            r = conn.getresponse()
            if r.status == 200 and json.loads(r.read())["last"] == 0:
                return
        except OSError:
            pass
        finally:
            conn.close()
        time.sleep(.05)
    raise TimeoutError("Receiver startup")


def run(test, app, parent, plan):
    fields = plan.split(":")
    rate, width, seconds = map(int, fields[:3])
    flags = set(fields[3:])
    if flags - {"burst", "offline", "level1", "level9", "deep", "large","reserve"} or not (
        1 <= rate <= 500000 and 1 <= seconds <= 120 and 1 <= width <= 32
        and rate * seconds <= 3_000_000 and rate * seconds * width <= 25_000_000
    ):
        raise ValueError(plan)
    # Budget both local and receiver databases, index pages and compaction slack.
    # Small loopback trials can run from a smaller scratch area.
    estimate = rate * seconds * (640 + width * 48)
    budget = 1024**3 + 128 * 1024**2 + min(3 * estimate, 3 * 1024**3)
    if shutil.disk_usage(parent).free < budget:
        raise OSError(f"Keep at least {budget // (1024**2) + 1} MiB free for this case")
    out = Path(tempfile.mkdtemp(dir=parent, prefix=plan.replace(":", "-")+"-"))
    # A bound idle socket guarantees a controlled refusal in the offline scenario.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        token = secrets.token_hex(32)
        env = dict(os.environ, OB_SYNC_TOKEN=token, OB_EDGE_ID="load-test",
                   OB_EDGE_DIR=str(out/"edge"), OB_CLOUD_DIR=str(out/"cloud"),
                   OB_CLOUD_PORT=str(port), OB_KEEP_HOURS="24", OB_QUOTA_MIB="512",
                   OB_BLOCK_SECONDS="30", OB_ZLIB_LEVEL="1" if "level1" in flags else "9" if "level9" in flags else "3",
                   LOAD_RATE=str(rate), LOAD_WIDTH=str(width), LOAD_SECONDS=str(seconds),
                   LOAD_QUEUE="12288" if "reserve" in flags else "8192" if "deep" in flags else "512",
                   LOAD_BATCH="512" if "large" in flags else "128",
                   LOAD_LINK="offline" if "offline" in flags else "online",
                   LOAD_SHAPE="burst" if "burst" in flags else "flat", LOAD_OUTPUT=str(out/"result.json"))
        cloud = None
        print("START", out.name, flush=True)
        with (out/"test.log").open("wb") as log:
            try:
                if "offline" not in flags:
                    sock.close()
                    cloud = sp.Popen([app, "--cloud"], env=env, stdout=log, stderr=sp.STDOUT)
                    wait_cloud(port, token, cloud)
                sp.run([test, TEST, "--ignored", "--exact", "--nocapture"], env=env,
                       stdout=log, stderr=sp.STDOUT, timeout=seconds+180, check=True)
            finally:
                if cloud is not None and cloud.poll() is None:
                    cloud.terminate()
                    cloud.wait(timeout=10)
    d = json.loads((out/"result.json").read_text(encoding="utf8"))
    if (d["queue"], d["batch"]) != (int(env["LOAD_QUEUE"]), int(env["LOAD_BATCH"])):
        raise RuntimeError("Wrong benchmark executable")
    d.update(case=plan, app_sha256=hashlib.sha256(app.read_bytes()).hexdigest(),
             test_sha256=hashlib.sha256(test.read_bytes()).hexdigest(),
             disk={p.name: p.stat().st_size for p in out.glob("*/*.redb")})
    (out/"result.json").write_text(json.dumps(d, indent=2), encoding="utf8")
    print(f"{plan} sent {d['sent']/d['inject_s']:.0f}/s stored {d['kept']/d['flush_s']:.0f}/s "
          f"lost {d['lost']}/{d['sent']} p99 {d['commitLagUs']['p99']/1000:.2f}ms "
          f"ack {d['ack']} lag {1000*(d['ack_s']-d['flush_s']):.1f}ms "
          f"blocks {d['verified']}/{d['blocks']} ratio {d['raw']/d['packed']:.2f}x", flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--test-bin", type=Path)
    ap.add_argument("--receiver", type=Path)
    ap.add_argument("cases", nargs="*", help="frames/s:points:seconds[:burst][:offline][:level1|level9][:deep][:reserve][:large]")
    args = ap.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    test = args.test_bin.resolve() if args.test_bin else test_binary()
    app = args.receiver.resolve() if args.receiver else HERE/"target/release"/("orangebee-live.exe" if os.name=="nt" else "orangebee-live")
    for spec in args.cases or DEFAULT:
        run(test, app, args.out.resolve(), spec)
