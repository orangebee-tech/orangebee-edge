"""Read-only release check. Compare with local files only with --tree."""
import argparse,base64,hashlib,json,re,tomllib
from pathlib import Path,PurePosixPath
from zipfile import ZipFile

REQUIRED={"examples/assembly.json","examples/interfaces-preview.json","examples/points.csv","examples/points.xlsx",
    "examples/roster.json","FIELD.md","LICENSE","openui/OPENUI-LICENSE.txt","OrangeBee.exe","OrangeBeeHistory.exe","QUICKSTART.txt",
    "Start-EdgeCloud.cmd","EDGE-CLOUD.md","TIME-SERIES.md","Start-Market.cmd","PROTOCOL-MARKET.md","Start-Field.cmd","Start-FieldDemo.cmd","Start-Preview.cmd","REPLAY.md","CHANGELOG.md","RELEASE_NOTES.md","UI-GUIDE.html","DESIGN-SYSTEM.md","THIRD-PARTY.md","THREE-LICENSE.txt",
    "pdfjs/LICENSE","PROTOCOL-IMPORT.md",
    "examples/modbus-manual.pdf","examples/registers.xlsx","examples/registers.csv","examples/registers.json",
    "examples/bad-order.txt","examples/fastener.txt","examples/fastener.json",
    "examples/bad-holdout.json","examples/meter-rtu.txt"}
def sha256(b):
    return hashlib.sha256(b).hexdigest()
def check_zip(z):
    names=z.namelist()
    assert names and len(set(n.lower() for n in names))==len(names)
    assert not z.testzip()
    for n in names:
        p=PurePosixPath(n)
        assert p.as_posix()==n and not p.root and ":" not in n and "\\" not in n
        assert not {".","..",".git","data","__pycache__","node_modules","target","model","bot-data","private","access.json","pki"}.intersection(p.parts)
        assert not p.name.startswith(".env")
        assert p.suffix.lower() not in (".pem",".key",".der",".redb",".pfx",".p12",".gguf",".log")
        body=z.read(n)
        assert not re.search(rb'(?<!\w)[a-f0-9]{32}\.[a-zA-Z0-9_-]{12,}(?!\w)',body),n
        # The TLS library embeds the PEM delimiter as parser data. Reject
        # material following a key delimiter, including encrypted PEM headers.
        assert not re.search(rb'-----BEGIN (?:\w+ )?PRIVATE KEY-----\s*(?:[\w+/]{32,}|Proc-Type:)',body),n
        if p.suffix.lower()!=".exe":
            assert not re.search(rb'-----BEGIN (?:\w+ )?PRIVATE KEY-----',body),n
        if p.suffix.lower()==".json":
            doc=json.loads(body)
            def examine(x):
                if isinstance(x,list):
                    for y in x:examine(y)
                if isinstance(x,dict):
                    assert not {"password","access_token","token_sha256","api_key","session_token","private_key"}.intersection(k.lower()for k in x),n
                    for y in x.values():examine(y)
            examine(doc)
def run(folder,root=None):
    win=folder/"OrangeBee-Edge-Windows-x64.zip"
    src=folder/"OrangeBee-Edge-source.zip"
    with ZipFile(win)as binaries,ZipFile(src)as files:
        check_zip(binaries)
        check_zip(files)
        names=files.read("live/qa/source-files.txt").decode("utf-8").splitlines()
        assert sorted(names)==sorted(files.namelist())
        assert {p for p in binaries.namelist()if not p.startswith("licenses/")}==REQUIRED
        app=binaries.read("OrangeBee.exe")
        export=binaries.read("OrangeBeeHistory.exe")
        assert app[:2]==export[:2]==b"MZ" and app!=export
        deps=binaries.read("THIRD-PARTY.md").count(b"](https://crates.io/crates/")
        assert deps>0
        assert b"pdfjs-dist 5.6.205" in binaries.read("THIRD-PARTY.md")
        assert sha256(files.read("live/pdfjs/pdf.min.mjs"))=="2221020ea508479dcc1221f36f2731656339230097c69ba1f78802832c0ad685"
        assert sha256(files.read("live/pdfjs/pdf.worker.min.mjs"))=="51a2fd1ea47f1a9b0814e65e0c336c739c54957795ee774e8f93cb81e8028dd1"
        assert binaries.read("examples/modbus-manual.pdf").startswith(b"%PDF-")
        # The standalone component sheet must be reproducible from the reviewed source.
        def text_source(n):
            return files.read("live/"+n).decode("utf-8")
        guide=text_source("components.html").replace("/* SHARED */",text_source("industrial.css"))
        guide=guide.replace("@@LOGO@@",base64.b64encode(files.read("console/company.png")).decode("ascii"))
        guide=guide.replace("@@VERSION@@",tomllib.loads(text_source("Cargo.toml"))["package"]["version"])
        guide=guide.replace("<!-- FACTORY -->",text_source("factory-mark.svg"))
        assert binaries.read("UI-GUIDE.html")==guide.encode("utf-8")
        for n in REQUIRED-{"UI-GUIDE.html","OrangeBee.exe","OrangeBeeHistory.exe","examples/points.xlsx","examples/points.csv","THIRD-PARTY.md"}:
            ref=n if n in {"LICENSE","CHANGELOG.md","RELEASE_NOTES.md"} else "live/"+n
            assert binaries.read(n)==files.read(ref),n
        if root:
            for n in names:
                path=root/n
                assert path.resolve()==path.absolute() and path.is_file()
                assert files.read(n)==path.read_bytes(),n
        return dict(app=sha256(app),app_bytes=len(app),export=sha256(export),export_bytes=len(export),windows_sha256=sha256(win.read_bytes()),
                windows_entries=len(binaries.namelist()),source_sha256=sha256(src.read_bytes()),source_entries=len(names),
                dependency_entries=deps,source_matched_local_files=bool(root),shared_files_equal=True)
if __name__=="__main__":
    if not __debug__:raise SystemExit("Enable Python assertions")
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory",type=Path)
    p.add_argument("--tree",action="store_true")
    args=p.parse_args()
    print(json.dumps(run(args.directory.resolve(),Path(__file__).resolve().parents[2] if args.tree else None),indent=2))
