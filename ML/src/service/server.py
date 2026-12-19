"""Internal JSON HTTP service for the recommendation engine.

Run from the repository root:

    venv\\Scripts\\python.exe ML\\src\\service\\server.py

Environment variables:
    ML_SERVICE_HOST   bind address (default 127.0.0.1)
    ML_SERVICE_PORT   port (default 8001)
    ML_SERVICE_TOKEN  optional shared secret; when set, every request except
                      GET /health must send it in the X-Service-Token header.

Endpoints (all JSON):
    GET  /health
    GET  /recipes/{id}
    GET  /recipes?q=<text>&limit=<n>
    POST /recommendations/profile
    POST /recommendations/hybrid
    POST /recommendations/similar

The service binds to loopback by default; it is meant to be reached only by
the Backend, which owns authentication, persistence and authorization.
"""

import hmac
import json
import logging
import os
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from service.engine import EngineInputError, RecommendationEngine  # noqa: E402

logger = logging.getLogger('ml_service')
MAX_BODY_BYTES = 64 * 1024
# Logged as a warning: close to the Backend's default wait (ML_SERVICE_TIMEOUT_MS 15 s).
SLOW_REQUEST_SECONDS = 10.0
SLOW_GET_SECONDS = 1.0
# The client closed the connection before the answer was written.
CLIENT_GONE = (ConnectionAbortedError, ConnectionResetError, BrokenPipeError)


class EngineHolder:
    """Load the data cache in the background so /health answers immediately."""

    def __init__(self, loader):
        self._loader = loader
        self._engine = None
        self._error = None
        self._lock = threading.Lock()

    def start(self):
        threading.Thread(target=self._load, daemon=True).start()

    def _load(self):
        try:
            engine = RecommendationEngine(self._loader())
        except Exception as error:  # pragma: no cover - logged for operators
            logger.exception('Recommendation engine failed to load.')
            with self._lock:
                self._error = type(error).__name__
            return
        with self._lock:
            self._engine = engine
        logger.info('Recommendation engine ready.')
        try:
            engine.prepare_groups()
            logger.info('Food-group masks ready.')
        except Exception:  # the first request that needs a group computes it
            logger.exception('Food-group masks could not be prepared.')
        try:
            engine.pantry.get()
            logger.info('Ingredient index ready.')
        except Exception:  # the first request builds it
            logger.exception('Ingredient index could not be prepared.')

    def set_engine(self, engine):
        with self._lock:
            self._engine = engine

    def get(self):
        with self._lock:
            return self._engine, self._error


def make_handler(holder, token=None):
    class Handler(BaseHTTPRequestHandler):
        server_version = 'FoodRecML/1.0'

        def log_message(self, fmt, *args):  # route access logs through logging
            logger.debug('%s - %s', self.address_string(), fmt % args)

        def _send(self, status, body):
            data = json.dumps(body, ensure_ascii=False).encode('utf-8')
            try:
                self.send_response(status)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except CLIENT_GONE:
                # The Backend stopped waiting (ML_SERVICE_TIMEOUT_MS, 15 s by
                # default) or restarted: one line instead of a traceback.
                self.close_connection = True
                logger.warning(
                    '%s %s: the client closed the connection after %.1f s; answer (HTTP %d) not sent.',
                    self.command, urlparse(self.path).path, self._elapsed(), status,
                )
                return
            self._log_timing(status, body)

        def _elapsed(self):
            started = getattr(self, '_started', None)
            return 0.0 if started is None else time.perf_counter() - started

        def _log_timing(self, status, body):
            """Every POST, and a GET that took SLOW_GET_SECONDS or more."""
            seconds = self._elapsed()
            if self.command != 'POST' and seconds < SLOW_GET_SECONDS:
                return
            items = body.get('items') if isinstance(body, dict) else None
            level = logging.WARNING if seconds >= SLOW_REQUEST_SECONDS else logging.INFO
            logger.log(
                level, '%s %s: HTTP %d in %.1f s%s',
                self.command, urlparse(self.path).path, status, seconds,
                f' ({len(items)} items)' if isinstance(items, list) else '',
            )

        def _error(self, status, message):
            self._send(status, {'error': message})

        def _authorized(self):
            if not token:
                return True
            supplied = self.headers.get('X-Service-Token', '')
            return hmac.compare_digest(supplied.encode(), token.encode())

        def _engine_or_error(self):
            engine, error = holder.get()
            if engine is None:
                self._send(HTTPStatus.SERVICE_UNAVAILABLE, {
                    'error': 'engine_unavailable',
                    'status': 'failed' if error else 'loading',
                })
            return engine

        def _read_json(self):
            length = self.headers.get('Content-Length')
            try:
                length = int(length)
            except (TypeError, ValueError):
                raise EngineInputError('Content-Length is required.')
            if not 0 < length <= MAX_BODY_BYTES:
                raise EngineInputError('Request body is empty or too large.')
            try:
                payload = json.loads(self.rfile.read(length).decode('utf-8'))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise EngineInputError('Request body must be valid JSON.')
            if not isinstance(payload, dict):
                raise EngineInputError('Request body must be a JSON object.')
            return payload

        def do_GET(self):
            self._started = time.perf_counter()
            url = urlparse(self.path)
            if url.path == '/health':
                engine, error = holder.get()
                if engine is None:
                    self._send(HTTPStatus.SERVICE_UNAVAILABLE, {
                        'status': 'failed' if error else 'loading'
                    })
                else:
                    self._send(HTTPStatus.OK, engine.status())
                return
            if not self._authorized():
                self._error(HTTPStatus.UNAUTHORIZED, 'unauthorized')
                return
            engine = self._engine_or_error()
            if engine is None:
                return
            try:
                status, body = self._get(url, engine)
            except EngineInputError as error:
                status, body = HTTPStatus.BAD_REQUEST, {'error': str(error)}
            except Exception:
                logger.exception('Recipe request failed.')
                status, body = HTTPStatus.INTERNAL_SERVER_ERROR, {'error': 'internal_error'}
            self._send(status, body)

        def _get(self, url, engine):
            """(status, body) of an authorised GET; nothing is sent here."""
            if url.path == '/recipes':
                query = parse_qs(url.query)
                limit_text = query.get('limit', ['20'])[0]
                offset_text = query.get('offset', ['0'])[0]
                if not limit_text.isdigit() or not offset_text.isdigit():
                    raise EngineInputError('limit and offset must be integers.')
                return HTTPStatus.OK, engine.search_page(
                    query.get('q', [''])[0], int(limit_text), int(offset_text)
                )
            if url.path.startswith('/recipes/'):
                raw_id = url.path[len('/recipes/'):]
                if not raw_id.isdigit() or len(raw_id) > 12:
                    raise EngineInputError('Recipe ID must be numeric.')
                recipe = engine.get_recipe(int(raw_id))
                if recipe is None:
                    return HTTPStatus.NOT_FOUND, {'error': 'recipe_not_found'}
                return HTTPStatus.OK, recipe
            return HTTPStatus.NOT_FOUND, {'error': 'not_found'}

        def do_POST(self):
            self._started = time.perf_counter()
            routes = {
                '/recommendations/profile': 'profile_recommendations',
                '/recommendations/hybrid': 'hybrid_recommendations',
                '/recommendations/similar': 'similar_recipes',
                '/recipes/batch': 'recipes_by_ids',
                '/recipes/by-ingredients': 'recipes_by_ingredients',
                '/recipes/search': 'search_recipes',
            }
            method_name = routes.get(urlparse(self.path).path)
            if method_name is None:
                self._error(HTTPStatus.NOT_FOUND, 'not_found')
                return
            if not self._authorized():
                self._error(HTTPStatus.UNAUTHORIZED, 'unauthorized')
                return
            engine = self._engine_or_error()
            if engine is None:
                return
            try:
                payload = self._read_json()
                items = getattr(engine, method_name)(payload)
            except EngineInputError as error:
                self._error(HTTPStatus.BAD_REQUEST, str(error))
                return
            except Exception:
                logger.exception('Recommendation request failed.')
                self._error(HTTPStatus.INTERNAL_SERVER_ERROR, 'internal_error')
                return
            self._send(HTTPStatus.OK, items if isinstance(items, dict) else {'items': items})

    return Handler


class MlServer(ThreadingHTTPServer):
    """HTTP server with room for requests that arrive together.

    The standard library lets only 5 connections wait to be accepted; Windows
    refuses the others. A 6-meal plan sends 6 requests at once and several
    users send more, so some plans failed with ml_unavailable (ch.84,
    ml_burst_before_ch84.json).
    """

    request_queue_size = 128


def main():
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s [%(levelname)s] %(name)s - %(message)s',
    )
    from recommendation.data_loader import load_and_prepare_data

    host = os.environ.get('ML_SERVICE_HOST', '127.0.0.1')
    port = int(os.environ.get('ML_SERVICE_PORT', '8001'))
    token = os.environ.get('ML_SERVICE_TOKEN') or None
    holder = EngineHolder(load_and_prepare_data)
    holder.start()
    server = MlServer((host, port), make_handler(holder, token))
    logger.info('ML service listening on http://%s:%d', host, port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
