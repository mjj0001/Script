#!/usr/bin/env python3
import pathlib, shutil, subprocess, tempfile, os
root=pathlib.Path.cwd()
def load(name):
    p=root/".github"/name
    return [l.strip() for l in p.read_text().splitlines() if l.strip() and not l.startswith("#")] if p.exists() else []
exclude=set(load("sync-exclude.txt")); local=load("sync-local.txt")
def is_local(rel): return any(rel==x or rel.startswith(x) for x in local)
with tempfile.TemporaryDirectory() as td:
    subprocess.check_call(["git","clone","--depth","1","https://github.com/githubdulong/Script.git",td+"/up"])
    up=pathlib.Path(td+"/up")
    for p in up.rglob("*"):
        if ".git" in p.parts or not p.is_file(): continue
        rel=str(p.relative_to(up))
        if rel in exclude or is_local(rel): continue
        dest=root/rel; dest.parent.mkdir(parents=True,exist_ok=True)
        data=p.read_bytes()
        try:
            t=data.decode("utf-8")
            t=t.replace("githubdulong/Script","mjj0001/Script").replace(r"githubdulong\/Script",r"mjj0001\/Script")
            data=t.encode()
        except UnicodeDecodeError: pass
        if not dest.exists() or dest.read_bytes()!=data: dest.write_bytes(data)
print("sync done")
