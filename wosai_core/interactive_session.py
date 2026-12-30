"""Timeout-bounded interactive session bridge between ComfyUI nodes and the UI."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Any

DEFAULT_TIMEOUT = 120.0
MAX_AGE = 300.0


@dataclass
class InteractiveSession:
    node_id: str
    payload: dict[str, Any] = field(default_factory=dict)
    event: threading.Event = field(default_factory=threading.Event)
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    result: dict[str, Any] | None = None
    cancelled: bool = False


class InteractiveSessionStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: dict[str, InteractiveSession] = {}

    def prune(self, max_age: float = MAX_AGE, now: float | None = None) -> None:
        stamp = time.time() if now is None else now
        with self._lock:
            stale = [key for key, session in self._sessions.items() if stamp - session.updated_at > max_age]
            for key in stale:
                session = self._sessions.pop(key)
                session.cancelled = True
                session.event.set()

    def create(self, node_id: str, payload: dict[str, Any]) -> InteractiveSession:
        self.prune()
        key = str(node_id)
        session = InteractiveSession(node_id=key, payload=dict(payload))
        with self._lock:
            previous = self._sessions.get(key)
            if previous is not None and not previous.event.is_set():
                # A new run owns this node id now; release the old waiter instead
                # of leaving it blocked until the default timeout.
                previous.cancelled = True
                previous.event.set()
            self._sessions[key] = session
        return session

    def get(self, node_id: str) -> InteractiveSession | None:
        with self._lock:
            return self._sessions.get(str(node_id))

    def heartbeat(self, node_id: str) -> bool:
        with self._lock:
            session = self._sessions.get(str(node_id))
            if session is None or session.event.is_set():
                return False
            session.updated_at = time.time()
            return True

    def submit(self, node_id: str, result: dict[str, Any]) -> bool:
        if not isinstance(result, dict):
            return False
        with self._lock:
            session = self._sessions.get(str(node_id))
            if session is None or session.event.is_set():
                return False
            session.result = dict(result)
            session.updated_at = time.time()
            session.event.set()
            return True

    def cancel(self, node_id: str) -> bool:
        with self._lock:
            session = self._sessions.get(str(node_id))
            if session is None or session.event.is_set():
                return False
            session.cancelled = True
            session.event.set()
            return True

    def wait(self, node_id: str, timeout: float = DEFAULT_TIMEOUT) -> dict[str, Any] | None:
        session = self.get(node_id)
        if session is None:
            return None
        done = session.event.wait(max(0.0, float(timeout)))
        with self._lock:
            if self._sessions.get(session.node_id) is session:
                self._sessions.pop(session.node_id)
        if not done or session.cancelled or session.result is None:
            return None
        return session.result


STORE = InteractiveSessionStore()


def emit_event(name: str, payload: dict[str, Any]) -> None:
    """Push a WS event to the frontend without breaking headless tests."""
    try:
        from server import PromptServer
        instance = getattr(PromptServer, "instance", None)
        if instance and hasattr(instance, "send_sync"):
            instance.send_sync(name, payload)
    except Exception:
        # Preview events are best-effort; a closed loop or missing server must
        # never fail the node execution that produced the image.
        pass


def setup_routes() -> None:
    """Register the session heartbeat / confirm / cancel endpoint."""
    from aiohttp import web
    from server import PromptServer

    from wosai_core.http_security import is_same_origin_request

    routes = PromptServer.instance.routes

    @routes.post("/wosai/interactive_session")
    async def wosai_interactive_session(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.Response(status=403, text="Forbidden")
        try:
            data = await request.json()
        except ValueError:
            return web.json_response({"status": "error", "message": "Invalid JSON"}, status=400)
        if not isinstance(data, dict):
            return web.json_response({"status": "error", "message": "Invalid payload"}, status=400)
        node_id = str(data.get("node_id") or "").strip()
        action = str(data.get("action") or "").strip()
        if not node_id:
            return web.json_response({"status": "error", "message": "node_id required"}, status=400)
        if action == "heartbeat":
            ok = STORE.heartbeat(node_id)
        elif action == "confirm":
            result = data.get("result")
            if result is None:
                result = {}
            if not isinstance(result, dict):
                return web.json_response(
                    {"status": "error", "message": "result must be an object"}, status=400
                )
            ok = STORE.submit(node_id, result)
        elif action == "cancel":
            ok = STORE.cancel(node_id)
        else:
            return web.json_response({"status": "error", "message": "Unknown action"}, status=400)
        return web.json_response({"status": "ok" if ok else "missing"})
