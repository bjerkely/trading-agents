"""Live intraday bar streaming over WebSocket.

The viewer's HTTP server is a synchronous ``ThreadingHTTPServer``. This module
runs a small ``websockets`` server in a daemon thread on its own port and keeps
one poller (``LiveQuoteHub``) for every subscribed ``(symbol, interval)``. The
hub polls the forming Massive bar, dedupes it, and queues frames per connection;
each connection's handler thread drains its queue and sends.

Only the still-forming rightmost bar is streamed. Completed-bar caches and the
signal/TTM/Cammo artifacts are never touched, so screening keeps using closed
bars.
"""

from __future__ import annotations

import base64
import hmac
import json
import queue
import threading
import time
import urllib.parse
from http import HTTPStatus
from typing import Callable

try:
    from websockets.datastructures import Headers
    from websockets.exceptions import ConnectionClosed
    from websockets.http11 import Response
    from websockets.sync.server import serve
except ImportError:  # pragma: no cover - dependency is declared in pyproject
    ConnectionClosed = Exception
    Headers = None
    Response = None
    serve = None

DEFAULT_TICK_SECONDS = 15.0
MAX_SYMBOLS_PER_CONNECTION = 16
MAX_CLIENTS = 256


class _Client:
    """One WebSocket connection: an outbound queue plus its subscription keys."""

    def __init__(self, connection) -> None:
        self.connection = connection
        self.queue: queue.Queue[str] = queue.Queue(maxsize=256)
        self.keys: set[tuple[str, str]] = set()

    def enqueue(self, frame: dict) -> None:
        text = json.dumps(frame, ensure_ascii=False)
        try:
            self.queue.put_nowait(text)
        except queue.Full:
            try:
                self.queue.get_nowait()
            except queue.Empty:
                pass
            try:
                self.queue.put_nowait(text)
            except queue.Full:
                pass

    def flush(self) -> bool:
        """Send queued frames; return False once the connection is gone."""
        while True:
            try:
                text = self.queue.get_nowait()
            except queue.Empty:
                return True
            try:
                self.connection.send(text)
            except (ConnectionClosed, OSError):
                return False


class LiveQuoteHub:
    """Shared poller that fans forming-bar updates out to subscribers."""

    def __init__(self, fetch: Callable[[str, str], dict | None], *,
                 tick: float = DEFAULT_TICK_SECONDS,
                 is_open: Callable[[], bool] | None = None) -> None:
        self.fetch = fetch
        self.tick = max(0.25, float(tick or DEFAULT_TICK_SECONDS))
        self.is_open = is_open
        self._lock = threading.RLock()
        self._subs: dict[tuple[str, str], set[_Client]] = {}
        self._last: dict[tuple[str, str], tuple] = {}
        self._last_frame: dict[tuple[str, str], dict] = {}
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None

    # ------------------------------------------------------------ lifecycle
    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._wake.clear()
        self._thread = threading.Thread(
            target=self._run, name="live-quote-hub", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()

    # -------------------------------------------------------- subscriptions
    def subscribe(self, client: _Client, symbol: str, interval: str) -> bool:
        symbol = str(symbol or "").strip().upper()
        interval = str(interval or "").strip().lower()
        if not symbol or not interval:
            return False
        if len(client.keys) >= MAX_SYMBOLS_PER_CONNECTION \
                and (symbol, interval) not in client.keys:
            return False
        key = (symbol, interval)
        with self._lock:
            self._subs.setdefault(key, set()).add(client)
            client.keys.add(key)
            cached = self._last_frame.get(key)
        if cached is not None:
            client.enqueue(cached)
        self._wake.set()
        return True

    def unsubscribe(self, client: _Client, symbol: str, interval: str) -> None:
        key = (str(symbol or "").strip().upper(),
               str(interval or "").strip().lower())
        with self._lock:
            members = self._subs.get(key)
            if members is not None:
                members.discard(client)
                if not members:
                    self._subs.pop(key, None)
            client.keys.discard(key)

    def drop(self, client: _Client) -> None:
        with self._lock:
            for key in list(client.keys):
                members = self._subs.get(key)
                if members is not None:
                    members.discard(client)
                    if not members:
                        self._subs.pop(key, None)
            client.keys.clear()

    # --------------------------------------------------------------- poller
    def _run(self) -> None:
        while not self._stop.is_set():
            if self.is_open is not None and not self.is_open():
                self._wake.wait(max(30.0, self.tick))
                self._wake.clear()
                continue
            with self._lock:
                keys = list(self._subs)
            for symbol, interval in keys:
                if self._stop.is_set():
                    return
                try:
                    payload = self.fetch(symbol, interval)
                except Exception:  # noqa: BLE001 - one bad symbol must not stop
                    payload = None
                if not payload or not payload.get("bar"):
                    continue
                bar = payload["bar"]
                try:
                    signature = (
                        payload.get("barTime"), bar["open"], bar["high"],
                        bar["low"], bar["close"], bar.get("volume") or 0,
                    )
                except (KeyError, TypeError):
                    continue
                key = (symbol, interval)
                with self._lock:
                    previous = self._last.get(key)
                    if previous == signature:
                        continue
                    self._last[key] = signature
                    members = list(self._subs.get(key, ()))
                new_bar = previous is None or previous[0] != signature[0]
                frame = {
                    "type": "bar",
                    "symbol": symbol,
                    "interval": interval,
                    "bar": [
                        payload.get("barTime"), bar.get("open"),
                        bar.get("high"), bar.get("low"), bar.get("close"),
                        bar.get("close"), bar.get("volume") or 0,
                    ],
                    "newBar": new_bar,
                    "asOf": payload.get("asOf"),
                }
                with self._lock:
                    self._last_frame[key] = frame
                    members = list(self._subs.get(key, ()))
                for client in members:
                    client.enqueue(frame)
            self._wake.wait(self.tick)
            self._wake.clear()


def _same_host_origin(request) -> bool:
    """Accept same-host pages; reject cross-site WebSocket hijacking."""
    origin = request.headers.get("Origin")
    if not origin:
        return True
    host = request.headers.get("Host") or ""
    try:
        origin_host = urllib.parse.urlsplit(origin).hostname
        request_host = urllib.parse.urlsplit(f"//{host}").hostname
    except ValueError:
        return False
    return bool(origin_host) and origin_host == request_host


class LiveServer:
    """Dedicated WebSocket listener for ``/api/live``."""

    def __init__(self, hub: LiveQuoteHub, authenticate,
                 *, host: str = "127.0.0.1", port: int = 8778,
                 path: str = "/api/live",
                 market_open: Callable[[], bool] | None = None,
                 basic_auth: tuple[str, str] | None = None) -> None:
        self.hub = hub
        self.authenticate = authenticate
        self.host = host
        self.port = int(port)
        self.path = path
        self.market_open = market_open
        self.basic_auth = basic_auth
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._server = None

    def start(self) -> None:
        if serve is None:
            print("[live] websockets is not installed; live bars disabled",
                  flush=True)
            return
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(
            target=self._serve, name="live-websocket", daemon=True)
        self._thread.start()

    def bound_port(self) -> int | None:
        server = self._server
        if server is None:
            return None
        try:
            return int(server.socket.getsockname()[1])
        except OSError:
            return None

    def stop(self) -> None:
        self._stop.set()
        server = self._server
        if server is not None:
            try:
                server.shutdown()
            except Exception:  # noqa: BLE001 - shutdown is best effort
                pass

    def _serve(self) -> None:
        try:
            with serve(
                self._handle,
                self.host,
                self.port,
                origins=None,
                process_request=self._process_request,
                max_size=1_000_000,
                ping_interval=20,
                ping_timeout=20,
            ) as server:
                self._server = server
                server.serve_forever()
        except OSError as exc:
            print(f"[live] websocket server unavailable: {exc}",
                  flush=True)
        finally:
            self._server = None

    def _basic_ok(self, request) -> bool:
        if not self.basic_auth:
            return True
        raw = request.headers.get("Authorization") or ""
        kind, _, payload = raw.partition(" ")
        if kind.lower() != "basic" or not payload.strip():
            return False
        try:
            decoded = base64.b64decode(payload.strip()).decode()
        except Exception:  # noqa: BLE001 - malformed credentials
            return False
        user, _, password = decoded.partition(":")
        return (hmac.compare_digest(user, self.basic_auth[0])
                and hmac.compare_digest(password, self.basic_auth[1]))

    def _process_request(self, connection, request):
        parsed = urllib.parse.urlsplit(request.path)
        if parsed.path != self.path:
            return connection.respond(HTTPStatus.NOT_FOUND, "not found\n")
        if not self._basic_ok(request):
            if Response is None or Headers is None:
                return connection.respond(HTTPStatus.UNAUTHORIZED,
                                          "site password required\n")
            return Response(
                HTTPStatus.UNAUTHORIZED, "Unauthorized",
                Headers({"WWW-Authenticate": 'Basic realm="Trading Agents"'}),
                b"site password required\n")
        if not _same_host_origin(request):
            return connection.respond(HTTPStatus.FORBIDDEN,
                                      "cross-origin request rejected\n")
        if not self.authenticate(request.headers.get("Cookie")):
            return connection.respond(HTTPStatus.UNAUTHORIZED,
                                      "login required\n")
        return None

    def _handle(self, connection) -> None:
        request = connection.request
        user = self.authenticate(request.headers.get("Cookie"))
        if not user:
            connection.close(code=1008, reason="login required")
            return
        client = _Client(connection)
        parsed = urllib.parse.urlsplit(request.path)
        query = urllib.parse.parse_qs(parsed.query)
        for raw in query.get("symbols", []) + query.get("symbol", []):
            for symbol in str(raw).split(","):
                symbol = symbol.strip().upper()
                if symbol:
                    self.hub.subscribe(
                        client, symbol, (query.get("interval") or ["5m"])[0])
        client.enqueue({
            "type": "hello",
            "tick": self.hub.tick,
            "marketOpen": (self.market_open() if self.market_open else True),
            "maxSymbols": MAX_SYMBOLS_PER_CONNECTION,
        })
        try:
            while not self._stop.is_set():
                if not client.flush():
                    break
                try:
                    raw = connection.recv(timeout=0.5)
                except TimeoutError:
                    continue
                try:
                    message = json.loads(raw)
                except (TypeError, ValueError):
                    client.enqueue({"type": "error", "error": "invalid json"})
                    continue
                if not isinstance(message, dict):
                    client.enqueue({"type": "error", "error": "invalid message"})
                    continue
                action = str(message.get("action") or "").lower()
                if action in ("subscribe", "sub"):
                    interval = message.get("interval") or "5m"
                    symbols = message.get("symbols")
                    if symbols is None:
                        symbols = [message.get("symbol")]
                    accepted = []
                    for symbol in symbols or []:
                        symbol = str(symbol or "").strip().upper()
                        if symbol and self.hub.subscribe(client, symbol, interval):
                            accepted.append(symbol)
                    client.enqueue({"type": "subscribed", "symbols": accepted,
                                    "interval": interval})
                elif action in ("unsubscribe", "unsub"):
                    interval = message.get("interval") or "5m"
                    symbols = message.get("symbols")
                    if symbols is None:
                        symbols = [message.get("symbol")]
                    for symbol in symbols or []:
                        self.hub.unsubscribe(
                            client, str(symbol or "").upper(), interval)
                    client.enqueue({"type": "unsubscribed",
                                    "symbols": [str(s or "").upper()
                                                for s in symbols or []],
                                    "interval": interval})
                elif action == "ping":
                    client.enqueue({"type": "pong"})
                else:
                    client.enqueue({"type": "error",
                                    "error": f"unknown action: {action}"})
        except (ConnectionClosed, OSError):
            pass
        finally:
            self.hub.drop(client)
            try:
                connection.close()
            except Exception:  # noqa: BLE001 - close is best effort
                pass
