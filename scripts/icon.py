"""Draws the placeholder icon (an open archway). Own artwork, no third-party assets."""
import subprocess, sys, tempfile, pathlib
from PIL import Image, ImageDraw
N = 2048; im = Image.new('RGBA', (N, N), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
u = N / 1024
def rr(a, r, f): d.rounded_rectangle([int(v * u) for v in a], int(r * u), fill=f)
rr((100, 100, 924, 924), 186, (28, 77, 60, 255))
def arch(x0, x1, top, base, f):
    r = (x1 - x0) / 2; d.ellipse([int(v * u) for v in (x0, top, x1, top + 2 * r)], fill=f); d.rectangle([int(v * u) for v in (x0, top + r, x1, base)], fill=f)
arch(272, 752, 236, 772, (238, 244, 236, 255)); arch(346, 678, 310, 772, (28, 77, 60, 255)); arch(420, 604, 402, 772, (242, 190, 92, 255))
out = pathlib.Path(sys.argv[1]); 
with tempfile.TemporaryDirectory(suffix='.iconset') as t:
    for s in (16, 32, 128, 256, 512):
        for k in (1, 2): im.resize((s * k, s * k), Image.LANCZOS).save(f'{t}/icon_{s}x{s}{"@2x" if k == 2 else ""}.png')
    subprocess.run(['iconutil', '-c', 'icns', t, '-o', str(out)], check=True)
im.resize((512, 512), Image.LANCZOS).save(out.with_suffix('.png'))
