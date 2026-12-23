"""Join the app's own views (sidebar, pages, overlay) into one picture. Used when macOS screen capture is not permitted."""
import base64, io, json, sys
from PIL import Image, ImageDraw
layers = json.load(sys.stdin); out = None; W = layers[0]['b']['width']
for l in layers:
    im = Image.open(io.BytesIO(base64.b64decode(l['png']))).convert('RGBA'); b = l['b']; s = im.width / b['width']
    if out is None: out = Image.new('RGBA', im.size); S = s
    if l['r']:
        m = Image.new('L', im.size, 0); ImageDraw.Draw(m).rounded_rectangle((0, 0, im.width - 1, im.height - 1), int(l['r'] * s), fill=255); im.putalpha(m)
    out.alpha_composite(im, (int(b['x'] * S), int(b['y'] * S)))
out.convert('RGB').save(sys.argv[1])
