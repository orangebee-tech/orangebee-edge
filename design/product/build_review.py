"""Build the offline review and a UTF-8 CSV from the two canonical Markdown files.
Usage: python build_review.py OUTPUT_DIRECTORY
"""
from pathlib import Path
import base64
import csv
import html
import json
import re
import sys

root = Path(__file__).resolve().parent
spec = (root / "PRODUCT.md").read_text(encoding="utf-8")
task_doc = (root / "TASKS.md").read_text(encoding="utf-8")


def check(condition, message):
    if not condition:
        raise ValueError(message)


def parse_tasks():
    rows, waves, ids = [], [], set()
    for part in re.split(r"(?m)^## (?=[A-Z]　)", task_doc)[1:]:
        lines = part.strip().splitlines()
        key, name = lines[0].split("　", 1)
        waves.append([key, name, lines[2]])
        for line in lines[3:]:
            if not line.startswith("|") or line.startswith(("|编号|", "|---")):
                continue
            row = [s.strip() for s in line.strip("|").split("|")]
            check(len(row) == 10 and all(row), line)
            tid, priority, _, days, deps, _, _, _, status, evidence = row
            check(re.fullmatch(key + r"\d{2}", tid) and tid not in ids, tid)
            check(priority in ("P0", "P1", "P2") and int(days) > 0, tid)
            check(status in ("待办", "进行中", "待验收", "已验收", "阻塞"), tid)
            if status == "已验收":
                check(evidence not in ("—", "-"), "Missing evidence " + tid)
            ids.add(tid)
            rows.append(row)
    check(rows and len(rows) == len(re.findall(r"(?m)^\|[A-Z]\d+\|", task_doc)), "Lost task")
    dependencies = {r[0]: set(r[4].split(",")) if r[4] != "-" else set() for r in rows}
    passed = {r[0] for r in rows if r[8] == "已验收"}
    for tid, deps in dependencies.items():
        check(deps <= ids, f"{tid}: missing {deps - ids}")
        if tid in passed:
            check(deps <= passed, f"{tid}: unverified dependencies")
    done = set()
    while done != ids:
        available = {i for i in ids - done if dependencies[i] <= done}
        check(available, f"Dependency cycle {ids - done}")
        done.update(available)
    return rows, waves


def render_spec(src):
    # This review uses only headings, paragraphs, lists and simple pipe tables.
    def inline(t):
        return re.sub(r"\*\*(.*?)\*\*", r"<strong>\1</strong>", html.escape(t))

    chunks = []
    links = re.findall(r"\]\(([^)]+)\)", src)
    for link in links:
        check((root / link).is_file(), link)
    for block in src.strip().split("\n\n"):
        lines = block.strip().splitlines()
        if not lines or block.startswith("[产品技能") or block.startswith("[实施任务"):
            continue
        if lines[0].startswith("#"):
            head = len(lines[0].split()[0])
            chunks.append(f"<h{head}>{inline(lines[0][head:].strip())}</h{head}>")
        elif lines[0].startswith("|"):
            chunks.append('<div class="tw"><table>')
            for i, line in enumerate(lines):
                if i == 1:
                    continue
                tag = "td" if i else "th"
                cells = line.strip("|").split("|")
                chunks.append("<tr>" + "".join(f"<{tag}>{inline(c.strip())}</{tag}>" for c in cells) + "</tr>")
            chunks.append("</table></div>")
        elif lines[0].startswith("- "):
            chunks.append("<ul>" + "".join("<li>" + inline(s[2:]) + "</li>" for s in lines) + "</ul>")
        else:
            chunks.append("<p>" + inline(block) + "</p>")
    return "\n".join(chunks)


def js(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


if __name__ == "__main__":
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    rows, waves = parse_tasks()
    template = (root / "review.template.html").read_text(encoding="utf-8")
    live = root.parents[1] / "live"
    runtime = "\n".join((live / path).read_text(encoding="utf-8") for path in
                        ("openui/parser.min.js", "openui/cards.js", "bot.js"))
    runtime = runtime.replace("/* DESIGN_CHAT */", (root / "demo-chat.js").read_text(encoding="utf-8"))
    sample = json.loads((root.parent / "operations/morning.json").read_text(encoding="utf-8"))
    template = template.replace("@@BOT_JS@@", "const obSample=" + js(sample) + ";\n" + runtime)
    for slot, name in (("BOT", "../../live/bot.html"), ("FACTORY", "factory.svg"),
                       ("BOT_CSS", "../../live/bot.css")):
        check(template.count("@@" + slot + "@@") == 1, name)
        template = template.replace("@@" + slot + "@@", (root / name).read_text(encoding="utf-8"))
    logo = base64.b64encode((root.parents[1] / "console/company.png").read_bytes()).decode()
    page = template.replace("@@LOGO@@", logo).replace("@@SPEC@@", render_spec(spec))
    page = page.replace("@@MODE@@", "demo")
    page = page.replace("@@TASKS@@", js(rows)).replace("@@WAVES@@", js(waves))
    check("@@" not in page, "Unresolved marker")
    (out / "产品设计与实施看板.html").write_text(page, encoding="utf-8")
    with (out / "实施任务清单.csv").open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow("编号 优先级 建议责任 人日 依赖 任务 验收条件 交付落点 状态 证据".split())
        for row in rows:
            writer.writerow(["'" + cell if cell.startswith(("=", "+", "@", "-")) and cell != "-" else cell for cell in row])
    print(f"Validated {len(rows)} tasks and {len(waves)} groups.")
    for priority in ("P0", "P1", "P2"):
        batch = [r for r in rows if r[1] == priority]
        print(priority, len(batch), sum(int(r[3]) for r in batch), "person-days")
