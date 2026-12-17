"""Machine-translation trial of recipe text, English -> Vietnamese, on this machine's CPU (ch.96).

Input: the sample written by translation_volume.py (200 recipes, seed 20261214).
For every recipe it translates the name, the description, the ingredient lines
(or the ingredient names when the recipe has no lines) and the steps, with one
local model, and writes every source/translation pair with automatic checks:
  * numbers: every number of the source (350, 1/2, 2.5) is in the translation;
  * unchanged: the translation equals the source;
  * length: translation/source characters outside 0.5-3.0;
  * repeat: a word 3-gram occurs 4+ times in the translation (looping output).
Also time per recipe and peak memory of the process.

Runs in a separate environment (torch CPU + transformers + sentencepiece + psutil),
not the project venv:
    <trvenv>\\Scripts\\python -I ML/src/evaluation/translation_trial.py <model> <sample.json> <out.json> [beams]
model: opus (Helsinki-NLP/opus-mt-en-vi) | nllb (facebook/nllb-200-distilled-600M) | envit5 (VietAI/envit5-translation)
Output length is capped at 2 x source tokens + 20 (a looping model otherwise runs to the cap of 400 tokens
with every beam; found on the first opus run, stopped after 30 minutes).
"""
import json
import re
import sys
import time
from pathlib import Path

import psutil
import torch
from huggingface_hub import hf_hub_download
from transformers import AutoModelForSeq2SeqLM, AutoTokenizer, PreTrainedTokenizerFast

MODELS = {
    'opus': {'id': 'Helsinki-NLP/opus-mt-en-vi'},
    'nllb': {'id': 'facebook/nllb-200-distilled-600M', 'src': 'eng_Latn', 'tgt': 'vie_Latn'},
    # transformers 5 cannot build this repo's T5 tokenizer from its sentencepiece files: load tokenizer.json.
    'envit5': {'id': 'VietAI/envit5-translation', 'prefix': 'en: ', 'strip': 'vi: ', 'tokenizerJson': True},
}
NUMBER = re.compile(r'\d+(?:[./,]\d+)*')
BATCH = 8


def checks(src, out):
    nums = NUMBER.findall(src)
    words = out.lower().split()
    grams = [' '.join(words[i:i + 3]) for i in range(len(words) - 2)]
    ratio = len(out) / max(1, len(src))
    return {
        'numbersKept': all(n in out for n in nums),
        'hasNumbers': bool(nums),
        'unchanged': out.strip().lower() == src.strip().lower(),
        'lengthOdd': not (0.5 <= ratio <= 3.0),
        'repeat': any(grams.count(g) >= 4 for g in set(grams)),
    }


def segments(recipe):
    out = [('name', recipe['name'])]
    if recipe['description'].strip():
        out.append(('description', recipe['description']))
    if recipe['ingredientLines']:
        out += [('ingredient_line', x) for x in recipe['ingredientLines']]
    else:
        out += [('ingredient', x) for x in recipe['ingredients']]
    out += [('step', x) for x in recipe['steps']]
    return [(k, t) for k, t in out if t and t.strip()]


def main(model_key, sample_path, out_path, beams, limit=None):
    torch.set_num_threads(max(1, psutil.cpu_count(logical=False) or 1))
    spec = MODELS[model_key]
    process = psutil.Process()
    t0 = time.time()
    if spec.get('tokenizerJson'):
        tok = PreTrainedTokenizerFast(tokenizer_file=hf_hub_download(spec['id'], 'tokenizer.json'),
                                      eos_token='</s>', pad_token='<pad>', unk_token='<unk>')
    else:
        tok = AutoTokenizer.from_pretrained(spec['id'], **({'src_lang': spec['src']} if 'src' in spec else {}))
    model = AutoModelForSeq2SeqLM.from_pretrained(spec['id'])
    model.eval()
    load_s = time.time() - t0
    gen = {'num_beams': beams}
    if 'tgt' in spec:
        gen['forced_bos_token_id'] = tok.convert_tokens_to_ids(spec['tgt'])
    recipes = json.loads(Path(sample_path).read_text(encoding='utf-8'))['recipes'][:limit]
    peak = process.memory_info().rss
    rows, per_recipe = [], []
    for i, recipe in enumerate(recipes):
        segs = segments(recipe)
        start = time.time()
        texts = [spec.get('prefix', '') + t for _, t in segs]
        outs = []
        for b in range(0, len(texts), BATCH):
            batch = tok(texts[b:b + BATCH], return_tensors='pt', padding=True, truncation=True, max_length=400)
            cap = min(400, 2 * int(batch['attention_mask'].sum(1).max()) + 20)
            with torch.inference_mode():
                ids = model.generate(**batch, **gen, max_new_tokens=cap, max_length=None)
            for o in tok.batch_decode(ids, skip_special_tokens=True):
                strip = spec.get('strip')
                outs.append(o[len(strip):] if strip and o.startswith(strip) else o)
            peak = max(peak, process.memory_info().rss)
        seconds = time.time() - start
        per_recipe.append({'id': recipe['id'], 'segments': len(texts), 'chars': sum(len(t) for _, t in segs),
                           'seconds': round(seconds, 2)})
        for (kind, src), out in zip(segs, outs):
            rows.append({'id': recipe['id'], 'kind': kind, 'src': src, 'vi': out, **checks(src, out)})
        print(f'{i + 1}/{len(recipes)} {seconds:.1f}s', flush=True)
        summary = write(spec, beams, load_s, peak, per_recipe, rows, out_path, done=i + 1 == len(recipes))
    print(json.dumps(summary, ensure_ascii=False, indent=1))


def write(spec, beams, load_s, peak, per_recipe, rows, out_path, done):
    """Written after every recipe, so a stopped run keeps what it translated."""
    secs = sorted(r['seconds'] for r in per_recipe)
    kinds = sorted({r['kind'] for r in rows})

    def share(key, subset):
        return {'n': len(subset), 'count': sum(1 for r in subset if r[key])}

    with_numbers = [r for r in rows if r['hasNumbers']]
    summary = {
        'model': spec['id'], 'complete': done, 'beams': beams, 'batch': BATCH, 'threads': torch.get_num_threads(),
        'torch': torch.__version__, 'loadSeconds': round(load_s, 1),
        'peakRssMB': round(peak / 2 ** 20), 'recipes': len(per_recipe), 'segments': len(rows),
        'chars': sum(r['chars'] for r in per_recipe),
        'totalSeconds': round(sum(secs), 1),
        'secondsPerRecipe': {'mean': round(sum(secs) / len(secs), 2), 'median': secs[len(secs) // 2],
                             'p90': secs[int(len(secs) * 0.9)], 'max': secs[-1]},
        'charsPerSecond': round(sum(r['chars'] for r in per_recipe) / sum(secs)),
        'numbersLost': {'segmentsWithNumbers': len(with_numbers),
                        'lost': sum(1 for r in with_numbers if not r['numbersKept'])},
        'byKind': {k: {'unchanged': share('unchanged', [r for r in rows if r['kind'] == k]),
                       'lengthOdd': share('lengthOdd', [r for r in rows if r['kind'] == k]),
                       'repeat': share('repeat', [r for r in rows if r['kind'] == k])} for k in kinds},
    }
    Path(out_path).write_text(json.dumps({'summary': summary, 'perRecipe': per_recipe, 'rows': rows},
                                         ensure_ascii=False, indent=1), encoding='utf-8')
    return summary


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]) if len(sys.argv) > 4 else 4,
         int(sys.argv[5]) if len(sys.argv) > 5 else None)
