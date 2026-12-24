"""Draws the app icon, the same open archway as the Mac app, full bleed as iOS wants it."""
import pathlib
from PIL import Image, ImageDraw
N = 4096; G = (28, 77, 60); im = Image.new('RGB', (N, N), G); d = ImageDraw.Draw(im)
p = lambda v: int(((v - 512) * 1.16 + 512) * N / 1024)
def arch(x0, x1, top, base, f):
    r = (x1 - x0) / 2; d.ellipse([p(x0), p(top), p(x1), p(top + 2 * r)], fill=f); d.rectangle([p(x0), p(top + r), p(x1), p(base)], fill=f)
arch(272, 752, 244, 780, (238, 244, 236)); arch(346, 678, 318, 780, G); arch(420, 604, 410, 780, (242, 190, 92))
im.resize((1024, 1024), Image.LANCZOS).save(pathlib.Path(__file__).parent.parent / 'Portico/Assets.xcassets/AppIcon.appiconset/icon.png')
