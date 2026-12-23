#!/bin/zsh
# Real screen picture of the Portico window. usage: realshot.sh out.png x y w h  (window bounds in points)
# Uses the paired Mac node, which the user already allowed to capture the screen. Only our window is kept.
set -e; d=$(mktemp -d); trap 'rm -rf $d' EXIT
node=$(openclaw nodes list --json 2>/dev/null | python3 -c "import json,sys;t=sys.stdin.read();d=json.loads(t[t.index('{'):]);n=d.get('paired') or d.get('nodes');print(next(x.get('nodeId') or x.get('id') for x in n if x.get('connected',True) and 'mac' in json.dumps(x).lower()))")
openclaw nodes invoke --node ${NODE_ID:-$node} --command screen.snapshot --params '{"format":"png","maxWidth":3840}' --json 2>/dev/null > $d/s.json
python3 - $d/s.json "$@" <<'P'
import json,base64,io,sys,subprocess
from PIL import Image
t=open(sys.argv[1]).read(); d=json.loads(t[t.index('{'):]); p=d.get('payload') or json.loads(d['payloadJSON'])
im=Image.open(io.BytesIO(base64.b64decode(p['base64']))); x,y,w,h,W=map(int,sys.argv[3:8]); s=im.width/W
im.crop((int(x*s),int(y*s),int((x+w)*s),int((y+h)*s))).convert('RGB').save(sys.argv[2]); print('shot',im.size,s)
P
