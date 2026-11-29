"""One shared MuseTalk GPU while local chat visitors are active."""

from collections import deque
from concurrent.futures import Future
import base64
import hashlib
import io
import json
import math
from pathlib import Path
import secrets
import threading
import time
import urllib.error
import urllib.request
import zipfile

from trial_api import api, create, recover, save_state, session_state

IDLE_SECONDS = 15 * 60
# A render can finish a final retried request after its five-minute polling
# deadline, then acknowledge deletion. Reserve eight minutes before dispatch.
RENDER_SECONDS = 8 * 60
# Cover the 70-second voice request and local audio/face preparation, with a
# hard limit if a synthesizer or encoder hangs before it can queue the clip.
PREPARATION_SECONDS = 3 * 60
# Retain the previous $0.36 cold-start allowance at the studio's conservative
# $1/hour reserve, sharing its paid time with subsequent jobs on this pod.
COLD_SECONDS = 0.36 * 3600 - 180
WORKER = Path(__file__).resolve().parent / "worker"


class RemotePod:
    def __init__(self, directory):
        directory.mkdir(exist_ok=True)
        self.path = directory / "service-state.json"
        self.name = "alina-musetalk-warm-" + secrets.token_hex(8)
        self.token = secrets.token_urlsafe(36)
        self.pod = None
        self.gpu = None

    def start(self):
        program = io.BytesIO()
        with zipfile.ZipFile(program, "w", zipfile.ZIP_DEFLATED) as archive:
            for filename in ("service.py", "infer.py", "setup.py", "weights.json"):
                archive.write(WORKER / filename, filename)
        boot = (
            "import os,io,base64,zipfile,runpy,sys; from pathlib import Path; "
            "p=Path('/tmp/alina-worker'); p.mkdir(exist_ok=True); os.chdir(p); sys.path.insert(0,str(p)); "
            "zipfile.ZipFile(io.BytesIO(base64.b64decode(os.environ.pop('MUSE_PROGRAM')))).extractall(p); "
            "runpy.run_path('service.py',run_name='__main__')"
        )
        state = session_state(self.name, self.path)
        record, gpu = create(
            self.name,
            {
                "entrypoint": ["/usr/bin/env", "python", "-u", "-c"],
                "cmd": [boot],
                "ports": ["8000/http"],
                "env": {
                    "MUSE_TRIAL_TOKEN": self.token,
                    "MUSE_PROGRAM": base64.b64encode(program.getvalue()).decode(),
                },
            },
        )
        self.pod = record["id"]
        state.update(
            pod=self.pod, gpu=gpu["id"], catalog_usd_per_hour=gpu["price"]["secure"]
        )
        save_state(self.path, state)
        deadline = time.monotonic() + 9 * 60
        next_check = 0
        previous = ""
        while time.monotonic() < deadline:
            if time.monotonic() >= next_check:
                if api("GET", "pods/" + self.pod)["status"] in (
                    "ERROR",
                    "FAILED",
                    "EXITED",
                    "TERMINATED",
                    "STOPPED",
                ):
                    raise RuntimeError("RunPod avslutade starten.")
                next_check = time.monotonic() + 15
            try:
                status = self.request("GET", "/status")["status"]
                note = "service " + status
            except (OSError, ValueError) as error:
                status = "warming"
                code = getattr(error, "code", None)
                note = "proxy " + str(code or type(error).__name__)
                if code == 401:
                    raise RuntimeError(
                        "Alinas worker avvisade sin sessionsnyckel."
                    ) from error
            if note != previous:
                print("Alina warm-up:", note, flush=True)
                previous = note
            if status == "ready":
                state["warmupSeconds"] = round(time.time() - state["started"], 3)
                save_state(self.path, state)
                return state["warmupSeconds"]
            if status == "failed":
                raise RuntimeError("MuseTalk kunde inte laddas.")
            time.sleep(1.5)
        raise TimeoutError("MuseTalk-uppvärmningen tog för lång tid.")

    def request(self, method, path, data=None, *, binary=False, wait_for_clip=False, retries=0):
        url = "https://" + self.pod + "-8000.proxy.runpod.net" + path
        req = urllib.request.Request(
            url,
            data=data,
            method=method,
            headers={
                "Authorization": "Bearer " + self.token,
                "Content-Type": "application/zip",
                "Accept": "video/mp4" if binary or wait_for_clip else "application/json",
                "User-Agent": "Alina-MuseTalk-Trial/1.0",
            },
        )
        for attempt in range(retries + 1):
            try:
                with urllib.request.urlopen(req, timeout=35) as response:
                    result = response.read(96 * 1024 * 1024 + 1)
                    info = response.headers.get("X-Alina-Clip") if wait_for_clip else None
                if len(result) > 96 * 1024 * 1024:
                    raise ValueError("Worker response is too large")
                if info is not None:
                    return {"status": "ready", "info": json.loads(info), "video": result}
                return result if binary else json.loads(result)
            except OSError:
                if attempt == retries:
                    raise
                time.sleep(1 + attempt)

    def render(self, folder):
        package = io.BytesIO()
        with zipfile.ZipFile(package, "w", zipfile.ZIP_DEFLATED) as archive:
            for name in ("face.png", "voice.wav"):
                archive.write(folder / name, name)
        path = "/jobs/" + folder.name
        deadline = time.monotonic() + 5 * 60
        status = self.request("POST", path, package.getvalue(), wait_for_clip=True, retries=2)
        while time.monotonic() < deadline:
            if status["status"] == "failed":
                raise RuntimeError("MuseTalk-renderingen misslyckades.")
            if status["status"] == "ready":
                info = status["info"]
                data = status["video"]
                if (
                    len(data) != info["bytes"]
                    or hashlib.sha256(data).hexdigest() != info["sha256"]
                ):
                    raise ValueError("Videons kontrollsumma stämmer inte.")
                (folder / "faces.mp4").write_bytes(data)
                (folder / "ready.json").write_text(json.dumps(info))
                self.gpu = info.get("gpu")
                self.request("DELETE", path)
                return info["inferenceSeconds"]
            status = self.request("GET", path + "/result", wait_for_clip=True, retries=2)
        raise TimeoutError("MuseTalk-renderingen tog för lång tid.")

    def close(self):
        if self.path.exists():
            recover(self.path)


class WarmWorker:
    def __init__(
        self, directory, reserve, *, idle_seconds=IDLE_SECONDS, factory=RemotePod
    ):
        self.directory, self.reserve = directory, reserve
        self.idle_seconds, self.factory = idle_seconds, factory
        self.condition = threading.Condition()
        self.queue = deque()
        self.preparations = {}
        self.until = self.paid_until = 0
        self.state = "sleeping"
        self.warmup_seconds = None
        self.inference_seconds = None
        self.gpu = None
        self.closing = False
        self.thread = threading.Thread(
            target=self._manage, name="Alina-MuseTalk", daemon=True
        )
        self.thread.start()

    def _active_until(self):
        return max(self.until, max(self.preparations.values(), default=0))

    def _extend(self, age=0, reserve=None, *, idle_seconds=None, prepare_until=0):
        now = time.monotonic()
        idle = self.idle_seconds if idle_seconds is None else idle_seconds
        end = now + idle - age
        # A live queued job owns the next pod's funded start while the old pod
        # closes, even if visitor idle time expires before cleanup finishes.
        pending_start = self.state == "cooling" and self.paid_until > now and any(
            not future.done() for _, future, _, _ in self.queue
        )
        cold = (
            self.state in ("sleeping", "failed", "cooling")
            and self._active_until() <= now and not pending_start
        )
        paid_end = max(end, prepare_until, now + COLD_SECONDS if cold else 0)
        # Activation reserves its whole requirement in one transaction. A
        # refused longer idle period must not consume a partial cold allowance.
        self._reserve_until(paid_end, reserve or self.reserve, check=reserve is not None)
        self.idle_seconds = idle
        self.until = max(self.until, end)
        if self.state in ("sleeping", "failed"):
            self.state = "warming"
        self.condition.notify()

    def activity(self, idle_seconds=None, age=0):
        with self.condition:
            if self.closing:
                raise ValueError("Studion stängs av.")
            self._extend(age, reserve=self.reserve, idle_seconds=idle_seconds)
            return self.status()

    def retain_for_reply(self, idle_seconds):
        # Cached audio/video and completed renders can keep an existing pod,
        # but playback alone never starts a replacement or delays shutdown.
        with self.condition:
            if self.closing or self.state not in ("warming", "ready", "rendering"):
                return
            try:
                self._extend(reserve=self.reserve, idle_seconds=idle_seconds)
            except Exception as error:
                # An optional idle tail must never fail an already usable clip.
                print("Alina idle extension:", type(error).__name__, flush=True)

    def status(self):
        with self.condition:
            return {
                "status": self.state,
                "idleSeconds": self.idle_seconds,
                "warmupSeconds": self.warmup_seconds,
                "inferenceSeconds": self.inference_seconds,
                "gpu": self.gpu,
            }

    def ensure_active(self, idle_seconds, reserve_cold=None, *, preparing_folder=None):
        with self.condition:
            if self.closing:
                raise RuntimeError("Studion stängs av.")
            now = time.monotonic()
            active = self._active_until() > now
            warm = self.state in ("ready", "rendering") and active
            deadline = now + PREPARATION_SECONDS if preparing_folder is not None else 0
            if not active:
                self._extend(reserve=reserve_cold, idle_seconds=idle_seconds, prepare_until=deadline)
            elif preparing_folder is not None:
                self._reserve_until(deadline, reserve_cold or self.reserve, check=True)
            elif not warm and reserve_cold is not None:
                # A second caller joins the same pending start. Its arrival
                # does not move the already-funded cold-start horizon.
                reserve_cold(0)
            if preparing_folder is not None:
                self.preparations[preparing_folder] = deadline
                self.condition.notify()
            return warm

    def finish_preparation(self, folder):
        with self.condition:
            if self.preparations.pop(folder, None) is not None:
                self.condition.notify()

    def _reserve_until(self, end, reserve, *, check=False):
        # Job-specific callbacks also check chat enablement when no new paid
        # time is needed. The caller holds the shared GPU's condition lock.
        now = time.monotonic()
        seconds = 0
        start = max(now, self.paid_until)
        if end > self.paid_until:
            seconds = math.ceil((end - start) / 60) * 60
        if seconds or check:
            reserve(seconds + (180 if seconds and self.paid_until <= now else 0))
        if seconds:
            self.paid_until = start + seconds

    def render(self, folder, reserve=None, *, reply_idle_seconds=None):
        future = Future()
        with self.condition:
            if self.closing:
                raise RuntimeError("Studion stängs av.")
            now = time.monotonic()
            expired = self._active_until() <= now
            if expired:
                # Synthesis may outlive the lease. Fund the whole new activation
                # before waking the manager, not only the render at dispatch.
                self._extend(reserve=reserve)
            elif reserve is not None:
                reserve(0)
            self.queue.append((folder, future, reserve, reply_idle_seconds))
            self.preparations.pop(folder, None)
            self.condition.notify()
        try:
            return future.result(timeout=16 * 60)
        except TimeoutError:
            # Cancellation succeeds only before dispatch. A timed-out queued
            # job must never buy time or reach the provider afterwards.
            future.cancel()
            raise

    def _retire(self, error=None):
        # Called under the condition lock before releasing the old lease.
        # Requests arriving during remote.close fund the next lease, which
        # cleanup must leave intact.
        self.state = "cooling"
        self.until = self.paid_until = 0
        self.preparations.clear()
        if error is not None:
            while self.queue:
                future = self.queue.popleft()[1]
                if future.set_running_or_notify_cancel():
                    future.set_exception(error)

    def _serve(self, remote):
        warmup = remote.start()
        heartbeat = time.monotonic() + 35
        while True:
            with self.condition:
                self.warmup_seconds = warmup
                self.state = "ready"
                if self.queue:
                    folder, future, reserve, reply_idle_seconds = self.queue.popleft()
                    if not future.set_running_or_notify_cancel():
                        continue
                    self.state = "rendering"
                else:
                    remaining = self._active_until() - time.monotonic()
                    if remaining <= 0 or self.closing:
                        self._retire()
                        return
                    if time.monotonic() < heartbeat:
                        self.condition.wait(
                            min(remaining, heartbeat - time.monotonic())
                        )
                        continue
                    future = None
            if future is None:
                remote.request("GET", "/status", retries=1)
            else:
                try:
                    with self.condition:
                        self._reserve_until(time.monotonic() + RENDER_SECONDS,
                                            reserve or self.reserve, check=reserve is not None)
                except Exception as error:
                    future.set_exception(error)
                    continue
                try:
                    seconds = remote.render(folder)
                    with self.condition:
                        self.inference_seconds = seconds
                        self.gpu = getattr(remote, "gpu", None)
                    if reply_idle_seconds is not None:
                        self.retain_for_reply(reply_idle_seconds)
                    future.set_result(seconds)
                except Exception as error:
                    future.set_exception(error)
                    raise
            heartbeat = time.monotonic() + 35

    def _manage(self):
        while True:
            with self.condition:
                self.condition.wait_for(
                    lambda: self.closing or self.queue or self._active_until() > time.monotonic()
                )
                while self.queue and self.queue[0][1].cancelled():
                    self.queue.popleft()
                if self.closing and not self.queue:
                    return
                if not self.queue and self._active_until() <= time.monotonic():
                    continue
                self.state = "warming"
                self.gpu = None
            remote = None
            failed = False
            try:
                remote = self.factory(self.directory)
                self._serve(remote)
            except Exception as error:
                print(
                    "Alina worker:",
                    type(error).__name__,
                    getattr(error, "code", ""),
                    flush=True,
                )
                with self.condition:
                    failed = True
                    self._retire(error)
            while remote is not None:
                try:
                    remote.close()
                    break
                except Exception as error:
                    print("Alina pod cleanup:", type(error).__name__, flush=True)
                    time.sleep(10)
            with self.condition:
                if self.queue or self._active_until() > time.monotonic():
                    self.state = "warming"
                else:
                    self.state = "failed" if failed else "sleeping"

    def close(self):
        with self.condition:
            self.closing = True
            self.until = 0
            self.condition.notify()
        self.thread.join(timeout=35)
