"""List free-licence candidates on Wikimedia Commons for each query (title, licence, size). Read-only."""
import json, sys, time, urllib.error, urllib.parse, urllib.request

API = 'https://commons.wikimedia.org/w/api.php'
UA = {'User-Agent': 'FoodRecSampleImages/1.0 (student project; sample sponsor pictures)'}
FREE = ('public domain', 'cc0', 'cc by', 'cc-by', 'pd')


def get(params):
    for wait in (10, 30, 60, 0):
        try:
            req = urllib.request.Request(API + '?' + urllib.parse.urlencode(params), headers=UA)
            return json.load(urllib.request.urlopen(req, timeout=30))
        except urllib.error.HTTPError as e:
            if e.code != 429 or not wait:
                raise
            time.sleep(wait)


def is_free(lic):
    low = lic.lower()
    return low.startswith(FREE) and '-nc' not in low and '-nd' not in low


def search(q, n=10):
    data = get({'action': 'query', 'format': 'json', 'generator': 'search', 'gsrnamespace': 6,
                'gsrsearch': q + ' filetype:bitmap', 'gsrlimit': n, 'prop': 'imageinfo',
                'iiprop': 'url|size|extmetadata|mime'})
    pages = data.get('query', {}).get('pages', {})
    out = []
    for pg in sorted(pages.values(), key=lambda x: x.get('index', 0)):
        ii = pg['imageinfo'][0]
        lic = ii.get('extmetadata', {}).get('LicenseShortName', {}).get('value', '')
        if is_free(lic):
            out.append(f"  {pg['title']} | {lic} | {ii['width']}x{ii['height']}")
    return out or [f'  (no free-licence result among {len(pages)})']


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    for q in sys.argv[1:]:
        print(q, flush=True)
        print('\n'.join(search(q)), flush=True)
        time.sleep(4)
