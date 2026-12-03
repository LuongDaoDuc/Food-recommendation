"""Time long excluded-ingredient lists on the running ML service (chapter 77).

A meal swap may send 60 excluded ingredients (30 of the plan + 30 of the
profile). Each term not seen since the service started scans the whole
catalogue, and the Backend waits 15 s. Start a fresh service (its caches must
be empty), wait for "Food-group masks ready" in its log, then run:

    venv\\Scripts\\python ML/src/evaluation/exclusion_limit_check.py <mode> <output.json>

swap      no terms, 30 new terms, 60 terms (30 of them new), the same 60, 61
parallel  4 requests at once with the same 30 new terms: a meal plan asks for
          every meal of the day at the same time
retry     60 new terms with the Backend's 15 s limit, repeated at once until
          the answer comes

The three modes use different words, so they can run one after another. One
run each, on a machine that also runs other programs: the times vary. No data
file is read. ML_SERVICE_TOKEN is used only if it is set.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

URL = os.environ.get('ML_SERVICE_URL', 'http://127.0.0.1:8001')
BACKEND_TIMEOUT = 15
SWAP = (
    'peanut shrimp egg milk wheat almond walnut cashew pecan crab '
    'lobster clam salmon tuna pork bacon ham beef lamb veal '
    'onion garlic mushroom celery tomato pepper cilantro avocado eggplant spinach '
    'broccoli cabbage carrot corn peas beans lentil chickpea tofu sesame '
    'mustard vinegar ginger cinnamon nutmeg coconut banana strawberry kiwi mango '
    'pineapple peach apple lemon orange chocolate coffee honey cream cheese'
).split()
RETRY = (
    'basil thyme oregano rosemary sage parsley dill mint cumin turmeric saffron '
    'paprika cardamom fennel anise clove leek shallot radish turnip beet squash '
    'pumpkin zucchini okra artichoke asparagus kale chard lettuce cucumber olive '
    'caper pickle raisin cranberry blueberry raspberry cherry plum apricot fig '
    'date grape papaya guava lychee pomegranate melon rhubarb oat barley quinoa '
    'rye couscous polenta molasses syrup vanilla yeast'
).split()
PARALLEL = (
    'sugar salt butter flour rice potato noodle sausage turkey duck '
    'anchovy sardine oyster mussel squid scallop trout halibut tilapia cod '
    'ketchup mayonnaise margarine yogurt ricotta feta mozzarella parmesan cheddar ghee'
).split()


def post(terms, timeout=300):
    body = json.dumps({'limit': 60, 'excludedIngredients': terms}).encode('utf-8')
    headers = {'Content-Type': 'application/json'}
    if os.environ.get('ML_SERVICE_TOKEN'):
        headers['X-Service-Token'] = os.environ['ML_SERVICE_TOKEN']
    request = urllib.request.Request(
        URL + '/recommendations/profile', data=body, headers=headers)
    started, items = time.perf_counter(), None
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status, items = response.status, len(json.load(response)['items'])
    except urllib.error.HTTPError as error:
        status = error.code
    except TimeoutError:
        status = 'timeout'
    row = {'terms': len(terms), 'status': status, 'items': items,
           'seconds': round(time.perf_counter() - started, 2)}
    print(row, flush=True)
    return row


def swap():
    return {
        'no_terms': post([]),
        # The plan was built with the first 30, then 30 new ones are added.
        'first_30_new': post(SWAP[:30]),
        'all_60_with_30_new': post(SWAP),
        'all_60_again': post(SWAP),
        'over_limit_61': post(SWAP + ['popcorn']),
    }


def parallel():
    started = time.perf_counter()
    with ThreadPoolExecutor(4) as pool:
        rows = list(pool.map(post, [PARALLEL] * 4))
    return {'requests': rows, 'all_done_seconds': round(time.perf_counter() - started, 2)}


def retry():
    attempts = []
    while len(attempts) < 5 and (not attempts or attempts[-1]['status'] == 'timeout'):
        attempts.append(post(RETRY, BACKEND_TIMEOUT))
    return {'attempts': attempts}


if __name__ == '__main__':
    for words, size in ((SWAP, 60), (RETRY, 60), (PARALLEL, 30)):
        assert len(set(words)) == len(words) == size
    assert not (set(SWAP) & set(RETRY) | set(SWAP) & set(PARALLEL) | set(RETRY) & set(PARALLEL))
    mode, path = sys.argv[1:]
    result = {'mode': mode, 'backend_timeout_seconds': BACKEND_TIMEOUT,
              **{'swap': swap, 'parallel': parallel, 'retry': retry}[mode]()}
    with open(path, 'w', encoding='utf-8') as handle:
        json.dump(result, handle, ensure_ascii=False, indent=2)
    print('saved', path)
