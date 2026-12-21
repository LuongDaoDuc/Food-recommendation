"""Download free-licence sample pictures for the sponsored products and campaigns (Wikimedia Commons),
draw simple text logos for the sample sponsors (they are made-up companies, so no real logo is used),
and write manifest.json with the source page, author and licence of every picture.

Pictures are cropped to 4:3, 800x600, JPEG quality 82 (well under the 512 KB limit of the Admin page).
Run from the repository root:  venv\\Scripts\\python -I Backend/scripts/sponsor-images/download.py
Then:                           cd Backend; npx ts-node scripts/sponsor-images.ts upload
"""
import html, io, json, re, sys, time, urllib.parse, urllib.request
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
from search import get, is_free, UA  # noqa: E402

HERE = Path(__file__).resolve().parent
FILES = HERE / 'files'
SIZE = (800, 600)

# Rows of the database (scripts/sponsor-images.ts list) and the Commons file chosen for each.
PICTURES = [
    ('product', '5b000000-0000-4000-8000-000000000001', 'Calcium-added skim milk', 'File:Glass of Milk (33657535532).jpg'),
    ('product', '5b000000-0000-4000-8000-000000000002', 'Yogurt with vitamin D', 'File:Yogurt, fruit, granola bowl (34999358091).jpg'),
    ('product', '5b000000-0000-4000-8000-000000000003', 'Orange juice with vitamin D', 'File:Orange juice 1.jpg'),
    ('product', '5b000000-0000-4000-8000-000000000004', 'Fortified soy milk', 'File:Soy milk.jpg'),
    ('product', '5b000000-0000-4000-8000-000000000005', 'Tofu made with nigari', 'File:Japanese SilkyTofu (Kinugoshi Tofu).JPG'),
    ('product', '5b000000-0000-4000-8000-000000000006', 'Canned pink salmon with bones', 'File:Canned salmon.jpg'),
    ('product', '5b000000-0000-4000-8000-000000000007', 'UV-exposed mushrooms', 'File:Agaricus bisporus mushroom.jpg'),
    ('product', '5b000000-0000-4000-8000-000000000008', 'Calcium and vitamin D tablet', 'File:Pill 1.jpg'),
    ('product', '5b000000-0000-4000-8000-000000000009', 'Iron tablet',
     'File:HK blue pills 膳食補充品 Dietary supplement October 2026 N13P 03.jpg'),
    ('product', '5b000000-0000-4000-8000-000000000010', 'Potassium capsule',
     'File:Omega deep sea three fish oil capsule pill photographed in West Bengal, India, August 5, 2024.jpg'),
    # Dairy campaign: no suitable free photo without a real brand, so a collage of its three product pictures.
    ('campaign', '5c000000-0000-4000-8000-000000000001', 'Dairy sample campaign',
     'collage:5b000000-0000-4000-8000-000000000001,5b000000-0000-4000-8000-000000000002,5b000000-0000-4000-8000-000000000003'),
    ('campaign', '5c000000-0000-4000-8000-000000000002', 'Soy and fish sample campaign', 'File:Cooked soybeans on plate.jpg'),
    ('campaign', '5c000000-0000-4000-8000-000000000003', 'Supplements sample campaign',
     'File:Pill Organizer With Vitamins And Medicines.jpg'),
]

LOGOS = [
    ('5a000000-0000-4000-8000-000000000001', 'Sample Dairy Co.', 'D', '#2f6f9f'),
    ('5a000000-0000-4000-8000-000000000002', 'Sample Soy & Fish Co.', 'SF', '#4f7d3a'),
    ('5a000000-0000-4000-8000-000000000003', 'Sample Supplements Co.', 'S', '#8a4f7d'),
]


def plain(text):
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', text or ''))).strip()


def slug(name):
    return re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')


def fetch_picture(title):
    data = get({'action': 'query', 'format': 'json', 'titles': title, 'prop': 'imageinfo',
                'iiprop': 'url|extmetadata', 'iiurlwidth': 1200})
    page = next(iter(data['query']['pages'].values()))
    info = page['imageinfo'][0]
    meta = info.get('extmetadata', {})
    licence = plain(meta.get('LicenseShortName', {}).get('value'))
    if not is_free(licence):
        raise SystemExit(f'{title}: licence {licence!r} is not free')
    url = info.get('thumburl') or info['url']
    for wait in (10, 30, 60, 0):
        try:
            raw = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60).read()
            break
        except urllib.error.HTTPError as e:
            if e.code != 429 or not wait:
                raise
            time.sleep(wait)
    picture = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert('RGB')
    return picture, {
        'source': info['descriptionurl'],
        'author': plain(meta.get('Artist', {}).get('value')) or 'unknown',
        'licence': licence,
        'licenceUrl': plain(meta.get('LicenseUrl', {}).get('value')) or None,
    }


def save_jpeg(picture, name):
    path = FILES / name
    picture.save(path, 'JPEG', quality=82, optimize=True, progressive=True)
    return path


def draw_logo(name, mark, colour):
    font_path = 'C:/Windows/Fonts/segoeuib.ttf'
    logo = Image.new('RGB', (600, 600), 'white')
    draw = ImageDraw.Draw(logo)
    draw.ellipse((150, 70, 450, 370), fill=colour)
    big = ImageFont.truetype(font_path, 130 if len(mark) == 1 else 110)
    draw.text((300, 220), mark, font=big, fill='white', anchor='mm')
    small = ImageFont.truetype(font_path, 40)
    for i, line in enumerate(name.replace(' Co.', '\nCo.').split('\n')):
        draw.text((300, 440 + i * 52), line, font=small, fill='#333333', anchor='mm')
    return logo


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    FILES.mkdir(exist_ok=True)
    manifest = []
    for sponsor_id, name, mark, colour in LOGOS:
        path = save_jpeg(draw_logo(name, mark, colour), f'logo-{slug(name)}.jpg')
        manifest.append({'kind': 'sponsor', 'id': sponsor_id, 'name': name, 'file': path.name,
                         'source': 'drawn by scripts/sponsor-images/download.py (Pillow, Segoe UI font)',
                         'author': 'project', 'licence': 'own work, sample logo of a made-up sponsor', 'licenceUrl': None})
        print(f'logo   {name}: {path.stat().st_size // 1024} KB', flush=True)
    for kind, row_id, name, title in PICTURES:
        if title.startswith('collage:'):
            parts = [next(m for m in manifest if m['id'] == pid) for pid in title[len('collage:'):].split(',')]
            collage = Image.new('RGB', SIZE, 'white')
            width = SIZE[0] // len(parts)
            for i, part in enumerate(parts):
                tile = ImageOps.fit(Image.open(FILES / part['file']).convert('RGB'), (width - 4, SIZE[1]), Image.LANCZOS)
                collage.paste(tile, (i * width + 2, 0))
            path = save_jpeg(collage, f'{kind}-{slug(name)}.jpg')
            manifest.append({'kind': kind, 'id': row_id, 'name': name, 'file': path.name,
                             'source': 'collage of: ' + ' ; '.join(p['source'] for p in parts),
                             'author': ' ; '.join(p['author'] for p in parts),
                             'licence': ' ; '.join(p['licence'] for p in parts), 'licenceUrl': None})
            print(f'{kind:8} {name}: collage of {len(parts)} product pictures', flush=True)
            continue
        picture, credit = fetch_picture(title)
        picture = ImageOps.fit(picture, SIZE, Image.LANCZOS)
        path = save_jpeg(picture, f'{kind}-{slug(name)}.jpg')
        manifest.append({'kind': kind, 'id': row_id, 'name': name, 'file': path.name, 'commonsTitle': title, **credit})
        print(f'{kind:8} {name}: {path.stat().st_size // 1024} KB, {credit["licence"]}, {credit["author"][:60]}', flush=True)
        time.sleep(3)
    (HERE / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'manifest.json: {len(manifest)} pictures')


if __name__ == '__main__':
    main()
