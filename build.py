import base64
import json
import os
from pathlib import Path
import subprocess

root=Path(__file__).resolve().parent
imports={}
for alias,file in {'#image':'image.js','#queue':'queue.js','#zip':'zip.js','#desktop':'desktop.js'}.items():
    imports[alias]='data:text/javascript;base64,'+base64.b64encode((root/'src'/file).read_bytes()).decode('ascii')
template=(root/'app.template.html').read_text('utf-8')
assert template.count('{{IMPORT_MAP}}') == 1 and template.count('{{MAIN_MODULE}}') == 1
html=template.replace('{{IMPORT_MAP}}',json.dumps({'imports':imports},separators=(',',':'))).replace('{{MAIN_MODULE}}',(root/'src'/'main.js').read_text('utf-8'))
(root/'web'/'index.html').write_text(html,'utf-8')
out=root/'TSprite.exe'
env=dict(os.environ,GOOS='windows',GOARCH='amd64',CGO_ENABLED='0')
subprocess.run(['go','build','-trimpath','-ldflags=-s -w -H=windowsgui','-o',str(out),'.'],cwd=root,env=env,check=True)
print('Built',out,out.stat().st_size)
