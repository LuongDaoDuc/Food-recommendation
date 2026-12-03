"""Start the ML service, wait until ready, record load time, memory and request latency.

Windows only (memory read with K32GetProcessMemoryInfo). One run per call, so the
catalogue variants are measured in separate processes:

  set ML_EXTENDED_CATALOGUE=0 & venv\\Scripts\\python -I ML/src/evaluation/ml_service_load_check.py raw <out.json>
  set ML_EXTENDED_CATALOGUE=1 & venv\\Scripts\\python -I ML/src/evaluation/ml_service_load_check.py extended <out.json>

<out.json> collects runs by label (an existing file is updated, not replaced).
The service is started on ML_SERVICE_PORT (default 8011, not the dev port).
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import json
import os
import statistics
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PORT = int(os.environ.get('ML_SERVICE_PORT', '8011'))
BASE = 'http://127.0.0.1:{}'.format(PORT)


class PMC(ctypes.Structure):
    _fields_ = [('cb', wt.DWORD), ('PageFaultCount', wt.DWORD),
                ('PeakWorkingSetSize', ctypes.c_size_t), ('WorkingSetSize', ctypes.c_size_t),
                ('QuotaPeakPagedPoolUsage', ctypes.c_size_t), ('QuotaPagedPoolUsage', ctypes.c_size_t),
                ('QuotaPeakNonPagedPoolUsage', ctypes.c_size_t), ('QuotaNonPagedPoolUsage', ctypes.c_size_t),
                ('PagefileUsage', ctypes.c_size_t), ('PeakPagefileUsage', ctypes.c_size_t)]


def memory(pid):
    k32 = ctypes.windll.kernel32
    handle = k32.OpenProcess(0x0400 | 0x0010, False, pid)
    pmc = PMC()
    pmc.cb = ctypes.sizeof(PMC)
    k32.K32GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb)
    k32.CloseHandle(handle)
    mb = 1024 * 1024
    return {'working_set_mb': round(pmc.WorkingSetSize / mb), 'peak_working_set_mb': round(pmc.PeakWorkingSetSize / mb),
            'private_mb': round(pmc.PagefileUsage / mb), 'peak_private_mb': round(pmc.PeakPagefileUsage / mb)}


def interpreter_pid(pid):
    """venv\\Scripts\\python.exe on Windows is a launcher; the interpreter is its child."""
    out = subprocess.run(
        ['powershell', '-NoProfile', '-Command',
         '(Get-CimInstance Win32_Process -Filter "ParentProcessId={}").ProcessId'.format(pid)],
        capture_output=True, text=True, check=False,
    ).stdout.split()
    return int(out[0]) if out else pid


def call(path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, headers={'Content-Type': 'application/json'})
    t = time.perf_counter()
    with urllib.request.urlopen(req, timeout=120) as res:
        payload = json.loads(res.read())
    return payload, (time.perf_counter() - t) * 1000


REQUESTS = {
    'profile_lunch_200': ('/recommendations/profile', {
        'categories': ['main_dish', 'soup', 'salad'], 'targetCaloriesPerMeal': 650,
        'strict': True, 'limit': 200,
        'targetMacroShares': {'protein': 0.25, 'fat': 0.3, 'carbohydrate': 0.45}}),
    'profile_vegetarian_breakfast_200': ('/recommendations/profile', {
        'categories': ['breakfast'], 'dietary': ['vegetarian'], 'targetCaloriesPerMeal': 450,
        'strict': True, 'limit': 200}),
    'search_chicken': ('/recipes?q=chicken&limit=20', None),
    'similar_1': ('/recommendations/similar', {'recipeIds': [137739], 'limit': 10}),
}


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    label, out = sys.argv[1], Path(sys.argv[2])
    env = dict(os.environ, ML_SERVICE_PORT=str(PORT), OPENBLAS_NUM_THREADS='1')
    env.pop('ML_SERVICE_TOKEN', None)
    t0 = time.time()
    proc = subprocess.Popen([sys.executable, str(ROOT / 'ML' / 'src' / 'service' / 'server.py')],
                            env=env, cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        health = None
        while time.time() - t0 < 900:
            if proc.poll() is not None:
                raise SystemExit('ML service exited with code {}'.format(proc.returncode))
            try:
                health, _ = call('/health')
                if health.get('status') == 'ready':
                    break
            except Exception:
                pass
            time.sleep(2)
        ready_s = round(time.time() - t0, 1)
        pid = interpreter_pid(proc.pid)
        mem_ready = memory(pid)
        latency = {}
        samples = {}
        for key, (path, body) in REQUESTS.items():
            times = []
            for _ in range(5):
                payload, ms = call(path, body)
                times.append(ms)
            latency[key] = {'median_ms': round(statistics.median(times), 1),
                            'max_ms': round(max(times), 1), 'runs': len(times)}
            items = payload if isinstance(payload, list) else payload.get('items', payload)
            if isinstance(items, list):
                samples[key] = {
                    'n': len(items),
                    'total': payload.get('total') if isinstance(payload, dict) else None,
                }
                samples[key]['ids'] = [item.get('id') for item in items]
        run = {
            'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
            'ML_EXTENDED_CATALOGUE': os.environ.get('ML_EXTENDED_CATALOGUE', '1'),
            'ready_seconds': ready_s,
            'health': health,
            'memory_after_ready': mem_ready,
            'memory_after_requests': memory(pid),
            'measured_pid_is_child': pid != proc.pid,
            'latency': latency,
            'results': samples,
        }
    finally:
        proc.terminate()
        proc.wait(timeout=60)
    data = json.loads(out.read_text(encoding='utf-8')) if out.exists() else {
        'script': 'ML/src/evaluation/ml_service_load_check.py', 'runs': {}}
    data['runs'][label] = run
    out.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(run, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
