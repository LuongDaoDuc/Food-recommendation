"""ch109c: compare two usda_fit_trial.py runs on the same sample (hand table FDC_TABLE=1 vs 2).

Usage: python hand_table_compare.py <out.json> <label>=<run1.json>,<run2.json> [...]
For each pair: trusted share, trusted with all 13 nutrients, recipes with an unmatched line, the hidden-sodium
check (sodium left out of the fit and of the trust test) on trusted recipes, and the recipes that changed side.
"""
import json
import sys
from pathlib import Path


def load(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def side(run):
    ff, sodium = run['fullFit'], run['leaveOneOut']['sodium_mg']
    energy = run['leaveOneOut']['energy_kcal']
    return {'trustedShare': ff['trustedShare'], 'trustedWithAll13Micro': ff['trustedWithAll13Micro'],
            'recipesWithUnmatchedLine': ff['recipesWithUnmatchedLine'],
            'hiddenSodiumTrusted': sodium['trusted'], 'hiddenEnergyTrusted': energy['trusted']}


def main(out, pairs):
    result = {'chapter': 'ch109c', 'what': 'hand table FDC_TABLE before vs after one batch of names (usda_name_table.table_for)',
              'pairs': {}}
    for label, (p1, p2) in pairs.items():
        a, b = load(p1), load(p2)
        assert a['seed'] == b['seed'] and a['n'] == b['n'], (p1, p2)
        assert [r['id'] for r in a['recipes']] == [r['id'] for r in b['recipes']]
        gained = [r2['id'] for r1, r2 in zip(a['recipes'], b['recipes']) if r2['trusted'] and not r1['trusted']]
        lost = [r1['id'] for r1, r2 in zip(a['recipes'], b['recipes']) if r1['trusted'] and not r2['trusted']]
        changed_micro = sum(1 for r1, r2 in zip(a['recipes'], b['recipes'])
                            if r1['trusted'] and r2['trusted'] and r1['micro'] != r2['micro'])
        result['pairs'][label] = {
            'seed': a['seed'], 'n': a['n'], 'population': a['population'], 'files': [Path(p1).name, Path(p2).name],
            'before': side(a), 'after': side(b), 'tableVersions': [a.get('handTableVersion'), b.get('handTableVersion')],
            'gained': len(gained), 'lost': len(lost), 'lostIds': lost,
            'trustedBothMicroChanged': changed_micro,
        }
        print(label, json.dumps({k: v for k, v in result['pairs'][label].items() if k not in ('lostIds', 'population', 'files')}))
    Path(out).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(sys.argv[1], {arg.split('=')[0]: arg.split('=')[1].split(',') for arg in sys.argv[2:]})
