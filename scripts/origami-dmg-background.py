# Draws the background of the macOS .dmg window (src-tauri/images/background.png) in the app's
# paper palette and fonts. Finder puts the app icon at (180, 170) and the Applications folder at
# (480, 170), see tauri.macos.conf.json. Needs Pillow and fontTools with brotli:
#   python3 scripts/origami-dmg-background.py src-tauri/images/background.png
import io
import sys

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

FONTS = 'src/origami/fonts'
out = sys.argv[1]
BG, INK, MUTED, ACCENT, CREASE = '#F2F2EF', '#16203C', '#5B6078', '#E0702B', '#A9ABB3'
W, H = 660, 400
K = 3  # draw big, scale down for smooth edges
img = Image.new('RGB', (W*K, H*K), BG)
d = ImageDraw.Draw(img)

def font(name, size, weight):
    ttf = TTFont(f'{FONTS}/{name}.woff2')
    ttf.flavor = None
    data = io.BytesIO()
    ttf.save(data)
    data.seek(0)
    f = ImageFont.truetype(data, size*K)
    try: f.set_variation_by_axes([weight])
    except Exception: pass
    return f

def pair(family, size, weight):
    return font(f'{family}-cyrillic', size, weight), font(f'{family}-latin', size, weight)

def runs(text, fonts):
    cyr, lat = fonts
    out = []
    for ch in text:
        f = cyr if 'Ѐ' <= ch <= 'ӿ' else lat
        if out and out[-1][1] is f: out[-1][0] += ch
        else: out.append([ch, f])
    return out

def centered(text, y, fonts, fill):
    parts = runs(text, fonts)
    width = sum(d.textlength(t, font=f) for t, f in parts)
    x = (W*K - width) / 2
    for t, f in parts:
        d.text((x, y*K), t, font=f, fill=fill, anchor='ls')
        x += d.textlength(t, font=f)

centered('OrigamiVPN', 62, pair('sofia', 46, 900), INK)
# dashed crease under the title, like the app's dividers
y = 80*K
for x in range(250*K, 410*K, 12*K):
    d.line([(x, y), (x + 6*K, y)], fill=CREASE, width=K)
# arrow from the app icon to the Applications folder
ay = 170*K
d.line([(262*K, ay), (392*K, ay)], fill=ACCENT, width=5*K)
d.polygon([(404*K, ay), (386*K, ay - 11*K), (386*K, ay + 11*K)], fill=ACCENT)
centered('Перетащите значок в папку Applications', 300, pair('onest', 18, 600), INK)
centered('Drag the icon to the Applications folder', 326, pair('onest', 15, 400), MUTED)
img.resize((W, H), Image.LANCZOS).save(out, optimize=True)
