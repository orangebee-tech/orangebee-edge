"""Assemble a clean offline Windows kit and matching source. Python 3.11+, Cargo.
Run after build-windows.cmd. The output and extraction directories must be new."""
from pathlib import Path
from zipfile import ZipFile,ZIP_DEFLATED
import sys,os,hashlib,tomllib,subprocess,shutil,re,json,argparse,io,csv
from openpyxl import Workbook
from openpyxl.styles import PatternFill,Font,Alignment
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

repo=Path(__file__).resolve().parents[2]
live=repo/"live"
def sha(f):return hashlib.sha256(f.read_bytes()).hexdigest()
def safe(p):
    return p.is_file() and not p.is_symlink()
def write(p,body):
    p.parent.mkdir(parents=True,exist_ok=True);p.write_text(body,encoding="utf-8")
def copy(f,p):
    assert safe(f),str(f)
    p.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(f,p)
def manifests(win):
    cargo=Path(os.environ.get("CARGO_HOME",Path.home()/".cargo"))
    out=subprocess.check_output(["cargo","tree","--offline","--locked","--manifest-path",str(live/"Cargo.toml"),
        "--target","x86_64-pc-windows-gnu","-e","normal","--prefix","none","--format","{p}"],cwd=repo,text=True,encoding="utf-8")
    versions=set(re.findall(r"^([a-zA-Z0-9_.+-]+) v([^ \n]+)",out,re.M))
    cargo_lock=tomllib.loads((live/"Cargo.lock").read_text("utf-8"))
    sums={(v["name"],v["version"]):v.get("checksum") for v in cargo_lock["package"]}
    lines=["# OrangeBee Edge · bundled components","",
           "OrangeBee source is under Apache-2.0. Dependencies retain their own licenses.",
           "The executable embeds Three.js, OpenUI and PDF.js (pdfjs-dist 5.6.205, Mozilla Foundation, Apache-2.0). See THREE-LICENSE.txt, openui/OPENUI-LICENSE.txt and pdfjs/LICENSE.",
           "Rust toolchain license texts are collected under licenses/rust.",
           "The unmodified source distributions of the MPL components are provided locally in licenses/sources. See https://mozilla.org/MPL/2.0/ for the license text.",
           "Open each .crate as a gzip-compressed tar archive. Checksums match Cargo.lock.","",
           "| Component | License expression | Source |","|---|---|---|"]
    n=0
    for name,v in sorted(versions):
        if name=="orangebee-live":continue
        tag=name+"-"+v
        pkg=next((cargo/"registry/src").glob("*/"+tag))
        info=tomllib.loads((pkg/"Cargo.toml").read_text("utf8"))["package"]
        license=info.get("license","See package")
        candidates=[f for f in pkg.iterdir() if safe(f) and f.name.upper().startswith(("LICENSE","COPYING","NOTICE","UNLICENSE","COPYRIGHT"))]
        for f in candidates:copy(f,win/"licenses"/tag/f.name)
        if "MPL" in license or not candidates:
            src=next((cargo/"registry/cache").glob("*/"+tag+".crate"))
            assert sha(src)==sums[name,v],tag
            copy(src,win/"licenses/sources"/src.name)
        lines.append(f"| {name} {v} | {license} | [crates.io](https://crates.io/crates/{name}/{v}) |")
        n+=1
    tc=Path(subprocess.check_output(["rustc","--print","sysroot"],text=True,encoding="utf-8").strip())
    for p in (tc/"share/doc/rust/licenses").glob("*.txt"):copy(p,win/"licenses/rust"/p.name)
    write(win/"THIRD-PARTY.md","\n".join(lines)+"\n")
    return n

def template(out):
    # Keep the downloadable spreadsheet consistent with the in-app CSV.
    code=(live/"field-ui.js").read_text("utf8").split("const efSampleCsv=[",1)[1].split("].join",1)[0]
    lines=re.findall(r"'([^'\n]+)'",code)
    assert len(lines)>=4
    csv_text="\n".join(lines)+"\n"
    write(out/"points.csv","\ufeff"+csv_text)
    rows=list(csv.reader(io.StringIO(csv_text)))
    book=Workbook();sheet=book.active;sheet.title="测点"
    for i,row in enumerate(rows,1):
        for j,v in enumerate(row,1):
            if i>1 and rows[0][j-1] in ("周期ms","站号","功能码","零基偏移","倍率","偏置","下限","上限") and v:
                v=float(v)
            c=sheet.cell(i,j,v);c.fill=PatternFill("solid",fgColor="203444" if i==1 else "F0F5F5" if i%2==0 else "FFFFFF")
            c.font=Font(name="Microsoft YaHei",size=10,bold=i==1,color="FFFFFF" if i==1 else "143244")
            c.alignment=Alignment(vertical="center",horizontal="left")
        sheet.row_dimensions[i].height=29 if i==1 else 24
    for j,key in enumerate(rows[0],1):
        sheet.column_dimensions[get_column_letter(j)].width=23 if key=="连接地址" else 16 if key in ["采集组","测点","设备名称","采集组ID"] else 13
    sheet.freeze_panes="D2";sheet.auto_filter.ref=sheet.dimensions
    for key,opts in [("功能码","1,2,3,4"),("语义","gauge,state,counter"),("类型","u16,i16,u32,i32,f32,bool")]:
        letter=get_column_letter(rows[0].index(key)+1)
        dv=DataValidation(type="list",formula1='"'+opts+'"',allow_blank=False);dv.showErrorMessage=True
        sheet.add_data_validation(dv);dv.add(f"{letter}2:{letter}20001")
    sheet.sheet_properties.tabColor="CE531C"
    guide=book.create_sheet("填写说明");guide.column_dimensions["A"].width=22;guide.column_dimensions["B"].width=99
    notes=[("橙蜂智能","只读 Modbus TCP 点表 · 复制模板后修改。示例仅指向本机演示端口。"),
        ("第一步","列名保持不变。选定设备 ID、连接 ID、采集组 ID 和测点 ID，后续改名时保留这些编号。"),
        ("第二步","偏移按零开始。不要直接把手册的 40001 写成偏移。先向设备方确认寄存器区、数据类型与字节序。"),
        ("第三步","使用数值或纯文本。工作表须命名为“测点”，不允许宏和公式。默认整份替换，请先查看差异。"),
        ("第四步","校验计划中的地址段和频率。可以追加“接入方式”和“每秒读取上限”列并设定经批准的值。"),
        ("联调","在现场只读联调前核对地址和授权。对照原始报文、工程值与独立仪表。短脉冲改用设备锁存或累计量。"),
        ("重要","模板仅供联调和教育。工程上线须按现场流程验收，地址、量程、倍率和单位均由工程师确认。")]
    for i,pair in enumerate(notes,1):
        for j,t in enumerate(pair,1):
            c=guide.cell(i,j,t);c.fill=PatternFill("solid",fgColor="203444" if i==1 else "F0F5F5" if j==1 else "FFFFFF")
            c.font=Font(name="Microsoft YaHei",size=11,bold=j==1 or i==1,color="FFFFFF" if i==1 else "143244")
            c.alignment=Alignment(vertical="center",wrap_text=True)
        guide.row_dimensions[i].height=38
    book.save(out/"points.xlsx")
def archive(file,items):
    seen=set()
    with ZipFile(file,'x',compression=ZIP_DEFLATED,compresslevel=8)as z:
        for p,rel in items:
            assert safe(p)and rel not in seen,(p,rel)
            assert not any(part in rel.split("/")for part in [".git","target","data","model","node_modules","__pycache__",".env","bot-data"])
            assert not rel.lower().endswith((".pem",".der",".redb",".log",".gguf"))
            assert not re.search(rb'(?<!\w)[a-f0-9]{32}\.[a-zA-Z0-9_-]{12,}(?!\w)',p.read_bytes()),rel
            seen.add(rel);z.write(p,rel)
    with ZipFile(file)as z:assert not z.testzip()
    print(file.name,len(seen),file.stat().st_size)
def sources():
    """Ship reviewed source names only. Local customer exports are never globbed."""
    manifest=live/"qa/source-files.txt"
    files=[]
    for name in manifest.read_text("utf8").splitlines():
        path=Path(name)
        if not name or path.as_posix()!=name or path.drive or path.root or ".." in path.parts:
            raise ValueError("Invalid relative source name")
        src=repo/path
        if not safe(src) or src.resolve()!=src.absolute():
            raise ValueError("Missing, linked or unreviewed source file: "+name)
        files.append((src,name))
    if not files or len(set(n for f,n in files))!=len(files):
        raise ValueError("Source list cannot be empty or contain duplicates")
    return files

def pack(root):
    root.mkdir(parents=True,exist_ok=True)
    win=root/"Windows";win.mkdir()
    for f in ["Start-EdgeCloud.cmd","EDGE-CLOUD.md","TIME-SERIES.md","Start-Market.cmd","PROTOCOL-MARKET.md","Start-Field.cmd","Start-FieldDemo.cmd","Start-Preview.cmd","REPLAY.md","THREE-LICENSE.txt","openui/OPENUI-LICENSE.txt","FIELD.md","QUICKSTART.txt","DESIGN-SYSTEM.md",
              "PROTOCOL-IMPORT.md","pdfjs/LICENSE"]:
        copy(live/f,win/f)
    for name in ("assembly.json","interfaces-preview.json","roster.json",
                 "modbus-manual.pdf","registers.xlsx","registers.csv","registers.json","bad-order.txt",
                 "fastener.txt","fastener.json","bad-holdout.json","meter-rtu.txt"):
        copy(live/"examples"/name,win/"examples"/name)
    copy(repo/"target/OrangeBee-Components.html",win/"UI-GUIDE.html")
    copy(repo/"LICENSE",win/"LICENSE")
    copy(repo/"CHANGELOG.md",win/"CHANGELOG.md")
    copy(repo/"RELEASE_NOTES.md",win/"RELEASE_NOTES.md")
    copy(live/"target/release/orangebee-live.exe",win/"OrangeBee.exe")
    copy(live/"target/release/examples/history.exe",win/"OrangeBeeHistory.exe")
    template(win/"examples")
    count=manifests(win)
    print("dependencies",count,"exe",sha(win/"OrangeBee.exe"))
    return win
if __name__=="__main__":
    if not __debug__:raise SystemExit("Enable Python assertions before building releases.")
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path",type=Path)
    parser.add_argument("--source-only",action="store_true")
    args=parser.parse_args()
    dest=args.path.resolve()
    if args.source_only:dest.mkdir(parents=True,exist_ok=True)
    if not args.source_only:
        win=pack(dest)
        archive(dest/"OrangeBee-Edge-Windows-x64.zip",[(p,p.relative_to(win).as_posix())for p in sorted(win.rglob("*")) if safe(p)])
    archive(dest/"OrangeBee-Edge-source.zip",sources())
