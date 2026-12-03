"""Where do the missing recipe photos and ingredient amounts live (ch.72)?

Read-only. Reads EVERY column and EVERY row of the CSV files in
ML/data/datasets and ML/data/processed (backup copies are skipped), in chunks,
and writes only totals to the output JSON. Three parts:

  columns     per file and column: missing/empty cells, mean text length, cells
              holding an image URL, cells holding "number + cooking unit"
  photos      share of the served catalogue with its own photo, and how many of
              the others could borrow one: from the same recipe (its dropped
              Kaggle copy) or from another recipe with the same normalized name
  quantities  RecipeIngredientQuantities (numbers without units) matched to the
              ingredient names, and how often the units can be read in the steps

Nothing is written to the data files and nothing is downloaded. The unit search
is a regular expression: it says that a text mentions an amount, not which
ingredient the amount belongs to.

Usage (repo root; refuses to overwrite the output):
  venv\\Scripts\\python -I ML/src/evaluation/catalogue_gap_audit.py \
      Report/report_assets/catalogue_gap_audit_ch72.json
"""
from __future__ import annotations

import gc
import json
import re
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src'):
    sys.path.insert(0, str(p))

from recommendation.data_loader import _parse_recipe_list  # noqa: E402
from recommendation.dedup import normalized_name  # noqa: E402
from recommendation.kaggle_catalogue import r_list  # noqa: E402

DATASETS = ROOT / 'ML' / 'data' / 'datasets'
PROCESSED = ROOT / 'ML' / 'data' / 'processed'
CHUNK = 20_000
EMPTY = {'', '[]', 'NA', 'character(0)'}
IMAGE_URL = r'https?://[^\s"\']+\.(?:jpe?g|png|webp)'
UNIT = (r'(?:cups?|tablespoons?|tbsps?|teaspoons?|tsps?|ounces?|oz|pounds?|lbs?|grams?|g|kg|ml|'
        r'milliliters?|liters?|litres?|quarts?|pints?|cans?|packages?|cloves?|sticks?|slices?)')
AMOUNT = r'\b\d+(?:[./]\d+)?(?:\s+\d+/\d+)?\s*' + UNIT + r'\b'
R_TOKEN = re.compile(r'"((?:[^"\\]|\\.)*)"|\bNA\b')
NUMBER = re.compile(r'^\s*\d+(?:\.\d+)?(?:\s+\d+\s*[/⁄]\s*\d+|\s*[/⁄]\s*\d+)?'
                    r'(?:\s*(?:-|to)\s*\d+(?:\.\d+)?(?:\s+\d+\s*[/⁄]\s*\d+|\s*[/⁄]\s*\d+)?)?\s*$')
FIRST_WORDS = re.compile(r'[a-z]+')


def quantities(value) -> list[str | None]:
    """R vector of amounts, one entry per ingredient line; None for NA."""
    if not isinstance(value, str) or value.strip() in EMPTY:
        return []
    text = value.strip()
    if not text.startswith('c(') and not text.startswith('"'):
        return [text]
    return [m.group(1) if m.group(1) not in (None, '', 'NA') else None for m in R_TOKEN.finditer(text)]


def key_words(value) -> set[str]:
    """Words of an ingredient name with a light plural folding."""
    return {w[:-1] if w.endswith('s') and len(w) > 3 else w for w in FIRST_WORDS.findall(str(value).lower())}


def share(part: int, whole: int) -> float | None:
    return round(part / whole, 4) if whole else None


def profile(path: Path) -> dict:
    """Totals for every column of one file."""
    rows = 0
    totals: dict[str, Counter] = {}
    for chunk in pd.read_csv(path, chunksize=CHUNK, dtype=str, keep_default_na=True):
        rows += len(chunk)
        for column in chunk.columns:
            values = chunk[column].dropna()
            count = totals.setdefault(column, Counter())
            count['missing'] += len(chunk) - len(values)
            count['emptyValue'] += int(values.str.strip().isin(EMPTY).sum())
            count['characters'] += int(values.str.len().sum())
            # A number or a date has neither a URL nor a unit.
            texts = values[values.str.contains(r'[A-Za-z]', regex=True)]
            if len(texts):
                count['withImageUrl'] += int(texts.str.contains(IMAGE_URL, regex=True).sum())
                count['withNumberAndUnit'] += int(texts.str.contains(AMOUNT, regex=True, case=False).sum())
    return {
        'rows': rows,
        'bytes': path.stat().st_size,
        'columns': {
            column: {
                'missing': count['missing'],
                'emptyValue': count['emptyValue'],
                'meanCharacters': round(count['characters'] / max(rows - count['missing'], 1), 1),
                'withImageUrl': count['withImageUrl'],
                'withNumberAndUnit': count['withNumberAndUnit'],
            }
            for column, count in totals.items()
        },
    }


def load_catalogue() -> tuple[pd.DataFrame, pd.DataFrame]:
    """The recipes the ML service serves (id, name, category, kaggle) and the dropped copies."""
    raw = pd.read_csv(PROCESSED / 'recipes_processed.csv', usecols=['id', 'name', 'category'])
    extended = pd.read_csv(PROCESSED / 'recipes_extended.csv', usecols=['id', 'name', 'category'])
    copies = pd.read_csv(PROCESSED / 'recipes_extended_duplicates.csv')
    raw['kaggle'] = False
    extended['kaggle'] = True
    # Same rule as the loader: rows already in RAW and the listed copies are left out.
    extended = extended[~extended['id'].isin(raw['id']) & ~extended['id'].isin(copies['kaggle_id'])]
    return pd.concat([raw, extended], ignore_index=True), copies


def photo_part(catalogue: pd.DataFrame, copies: pd.DataFrame, photos: set[int], photo_names: set[str]) -> dict:
    own = catalogue['id'].isin(photos)
    copied_raw = set(copies.loc[copies['kaggle_id'].isin(photos), 'raw_id'])
    copy = ~own & catalogue['id'].isin(copied_raw)
    keys = catalogue['name'].map(normalized_name)
    same_name = ~own & ~copy & keys.ne('') & keys.isin(photo_names)
    left = ~(own | copy | same_name)

    def tiers(mask) -> dict:
        n = int(mask.sum())
        result = {'recipes': n}
        for label, tier in (('ownPhoto', own), ('photoOfDroppedCopy', copy),
                            ('photoOfSameName', same_name), ('noPhoto', left)):
            found = int((tier & mask).sum())
            result[label] = found
            result[label + 'Share'] = share(found, n)
        return result

    # Last one to three words ("chicken soup"): the dish types an open photo
    # library would have to cover. Phrases overlap, so counts must not be added.
    endings: Counter = Counter()
    for key in keys[left]:
        words = key.split()
        for size in (1, 2, 3):
            if len(words) >= size:
                endings[' '.join(words[-size:])] += 1
    everything = pd.Series(True, index=catalogue.index)
    return {
        'note': 'tiers exclude each other, in this order; same-name photos show a different recipe',
        'all': tiers(everything),
        'raw': tiers(~catalogue['kaggle']),
        'kaggle': tiers(catalogue['kaggle']),
        'noPhotoByCategory': {str(k): int(v) for k, v in catalogue.loc[left, 'category'].value_counts().items()},
        'noPhotoNameEndingsTop300': endings.most_common(300),
    }


def scan_export(catalogue: pd.DataFrame) -> tuple[set[int], set[str], dict]:
    """One pass over every column of the Kaggle export: photos and amounts."""
    raw_ids = set(catalogue.loc[~catalogue['kaggle'], 'id'])
    kaggle_ids = set(catalogue.loc[catalogue['kaggle'], 'id'])
    raw_lines: dict[int, list[str]] = {}
    for chunk in pd.read_csv(DATASETS / 'RAW_recipes.csv', chunksize=CHUNK):
        for recipe_id, text in zip(chunk['id'], chunk['ingredients']):
            if recipe_id in raw_ids:
                raw_lines[int(recipe_id)] = [sys.intern(str(i)) for i in _parse_recipe_list(text)[0]]

    photos: set[int] = set()
    photo_names: set[str] = set()
    stats = {'raw': Counter(), 'kaggle': Counter()}
    order = Counter()
    bad_amounts: Counter = Counter()
    seen: set[int] = set()
    for chunk in pd.read_csv(DATASETS / 'recipes.csv', chunksize=CHUNK, low_memory=False):
        chunk['RecipeId'] = pd.to_numeric(chunk['RecipeId'], errors='coerce')
        chunk = chunk[chunk['RecipeId'].notna()]
        # "Minutes" and oven settings are not units here, so a hit is an amount in the text.
        has_unit = chunk['RecipeInstructions'].fillna('').str.contains(AMOUNT, regex=True, case=False)
        for recipe_id, name, images, amounts, parts, unit in zip(
                chunk['RecipeId'].astype(int), chunk['Name'], chunk['Images'],
                chunk['RecipeIngredientQuantities'], chunk['RecipeIngredientParts'], has_unit):
            if recipe_id in seen:
                continue
            seen.add(recipe_id)
            if any(url.startswith('https://') for url in r_list(images)):
                photos.add(recipe_id)
                photo_names.add(normalized_name(name))
            source = 'raw' if recipe_id in raw_ids else 'kaggle' if recipe_id in kaggle_ids else None
            if source is None:
                continue
            count = stats[source]
            entries = quantities(amounts)
            parts_list = r_list(parts)
            names = raw_lines.get(recipe_id, []) if source == 'raw' else parts_list
            present = [e for e in entries if e is not None]
            count['recipesInExport'] += 1
            count['withAnyAmount'] += bool(present)
            count['lines'] += len(names)
            count['amountEntries'] += len(entries)
            count['amountsPresent'] += len(present)
            readable = sum(bool(NUMBER.match(e)) for e in present)
            count['amountsReadable'] += readable
            if readable < len(present):
                bad_amounts.update(e[:30] for e in present if not NUMBER.match(e))
            count['stepsMentionNumberAndUnit'] += bool(unit)
            if names and len(entries) == len(names):
                count['sameCount'] += 1
                count['sameCountLines'] += len(names)
                count['sameCountAmountsPresent'] += len(present)
                count['sameCountAllPresent'] += len(present) == len(names)
                count['sameCountAndStepsWithUnit'] += bool(unit)
            elif names and present:
                count['differentCountWithAmounts'] += 1
            # Are the two sources in the same order? Compared where no name was lost.
            if source == 'raw' and names and len(parts_list) == len(names):
                order['recipes'] += 1
                matches = sum(bool(key_words(a) & key_words(b)) for a, b in zip(names, parts_list))
                order['lines'] += len(names)
                order['linesSharingAWord'] += matches
                order['recipesWithEveryLine'] += matches == len(names)

    def describe(source: str, total: int) -> dict:
        count = stats[source]
        result = {'recipes': total, **{key: int(value) for key, value in sorted(count.items())}}
        for key in ('recipesInExport', 'withAnyAmount', 'sameCount', 'sameCountAllPresent',
                    'stepsMentionNumberAndUnit', 'sameCountAndStepsWithUnit'):
            result[key + 'Share'] = share(count[key], total)
        result['amountsReadableShare'] = share(count['amountsReadable'], count['amountsPresent'])
        return result

    amounts_part = {
        'note': 'amounts have no unit in the export; the unit search in the steps does not link an amount to an '
                'ingredient. For RAW recipes the names are the RAW lines, for Kaggle recipes RecipeIngredientParts. '
                'Equal counts make a match possible, they do not prove it.',
        'raw': describe('raw', len(raw_ids)),
        'kaggle': describe('kaggle', len(kaggle_ids)),
        'rawVersusExportOrder': {
            **{key: int(value) for key, value in order.items()},
            'linesSharingAWordShare': share(order['linesSharingAWord'], order['lines']),
            'recipesWithEveryLineShare': share(order['recipesWithEveryLine'], order['recipes']),
        },
        'unreadableAmountsTop20': bad_amounts.most_common(20),
    }
    return photos, photo_names, amounts_part


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    out = Path(sys.argv[1])
    if out.exists():
        raise SystemExit(f'{out} exists; choose another name')
    start = time.time()

    catalogue, copies = load_catalogue()
    photos, photo_names, amounts_part = scan_export(catalogue)
    photo_result = photo_part(catalogue, copies, photos, photo_names)
    print('photos and quantities done', round(time.time() - start), 's', flush=True)
    del catalogue, copies, photos, photo_names
    gc.collect()

    files = {}
    paths = [p for base in (DATASETS, PROCESSED) for p in sorted(base.rglob('*.csv'))
             if not any(part.startswith('backup') for part in p.relative_to(base).parts)]
    for path in paths:
        files[path.relative_to(ROOT).as_posix()] = profile(path)
        print('read', path.name, files[path.relative_to(ROOT).as_posix()]['rows'], 'rows', flush=True)

    result = {
        'generatedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/evaluation/catalogue_gap_audit.py',
        'seconds': round(time.time() - start, 1),
        'imageUrlPattern': IMAGE_URL,
        'amountPattern': AMOUNT,
        'photos': photo_result,
        'quantities': amounts_part,
        'files': files,
    }
    out.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')
    print('saved', out, result['seconds'], 's')


if __name__ == '__main__':
    main()
