"""Real SQLite/queue regressions; synthesis, GPU and all network traffic are mocked."""

from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import Mock, patch

import cloud
import server


class SpeechQueueTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.cache = Path(self.temp.name)
        env = patch.multiple(server, HOSTED=True, HOSTED_TOKEN="x" * 48,
                             CACHE=self.cache, DB=self.cache / "studio.sqlite3",
                             MONTHLY_POLICY="200", MONTHLY_LIMIT=200)
        env.start()
        self.addCleanup(env.stop)
        server.initialize()
        server.worker.close()
        worker = patch.object(server, "worker", Mock())
        self.worker = worker.start()
        self.addCleanup(worker.stop)
        pool = patch.object(server.POOL, "submit")
        self.pool = pool.start()
        self.addCleanup(pool.stop)
        self.cfg = server.settings()

    def enabled(self, enabled):
        with closing(server.db()) as cx, cx:
            cx.execute("INSERT OR REPLACE INTO settings VALUES(1,?)",
                       (json.dumps({**self.cfg, "enabled": enabled}),))

    def enqueue(self, text="Ett automatiskt svar", *, audition=False, method="visemes"):
        job = server.submit("account-test", text, {**self.cfg, "method": method}, audition=audition)
        return job["id"], self.pool.call_args.args

    def read(self, job):
        with closing(server.db()) as cx:
            return dict(cx.execute(
                "SELECT jobs.*,COALESCE(intents.audition,0) AS audition FROM jobs "
                "LEFT JOIN job_intents AS intents ON intents.job=jobs.id WHERE jobs.id=?", (job,),
            ).fetchone())

    def reserved(self):
        with closing(server.db()) as cx:
            return cx.execute("SELECT COALESCE(SUM(micros),0) FROM monthly_budget").fetchone()[0]

    def recording(self, cache, key, text, voice, tempo, api_key, reserve):
        reserve()
        wav = self.cache / "mock-voice.wav"
        wav.write_bytes(b"RIFFmock")
        return wav, {"onset": 0, "cues": []}, False

    def test_disabled_after_enqueue_cancels_both_methods_before_any_cost_or_provider(self):
        for method in ("visemes", "musetalk"):
            with self.subTest(method=method):
                self.enabled(True)
                job, (_, *args) = self.enqueue(method=method)
                self.assertEqual(self.reserved(), 0)
                self.enabled(False)
                with patch.object(server, "recording") as recording:
                    server.prepare_render(*args)
                    recording.assert_not_called()
                self.assertEqual(self.read(job)["status"], "chat_disabled")
                self.assertEqual(self.read(job)["gpu"], 0)
                self.assertEqual(self.reserved(), 0)
                self.worker.ensure_active.assert_not_called()

    def test_explicit_audition_is_persisted_and_cannot_share_automatic_pending_job(self):
        text = "x" * 23
        auto, (_, *automatic) = self.enqueue(text)
        audition, (_, *explicit) = self.enqueue(text, audition=True)
        self.assertNotEqual(auto, audition)
        self.assertEqual(server.submit("account-test", text, self.cfg)["id"], auto)
        self.assertEqual(self.read(auto)["audition"], 0)
        self.assertEqual(self.read(audition)["audition"], 1)
        self.enabled(False)
        with patch.object(server, "recording", side_effect=self.recording) as recording:
            server.prepare_render(*automatic)
            server.prepare_render(*explicit)
            self.assertEqual(recording.call_count, 1)
        self.assertEqual(self.read(auto)["status"], "chat_disabled")
        self.assertEqual(self.read(audition)["status"], "ready")
        self.assertEqual(self.reserved(), 23_000)

    def test_ready_clip_is_reused_across_intents_for_the_same_visitor(self):
        job, (_, *args) = self.enqueue("Is", audition=True)
        with patch.object(server, "recording", side_effect=self.recording):
            server.prepare_render(*args)
        self.pool.reset_mock()
        with patch.object(server, "MONTHLY_LIMIT", 0):
            cached = server.submit("account-test", "Is", self.cfg)
        self.assertEqual(cached, {"id": job, "status": "ready", "videoCached": True})
        self.pool.assert_not_called()
        self.assertNotEqual(server.submit("account-other", "Is", self.cfg)["id"], job)
        self.enabled(False)
        with self.assertRaises(server.ChatSpeechDisabled):
            server.submit("account-test", "Is", self.cfg)

    def test_voice_budget_reports_the_requested_and_remaining_reservations(self):
        with patch.object(server, "MONTHLY_LIMIT", 0.10), patch.object(server, "recording", side_effect=self.recording):
            job, (_, *args) = self.enqueue("x" * 90)
            server.prepare_render(*args)
            self.assertEqual(self.read(job)["status"], "ready")
            job, (_, *args) = self.enqueue("Is")
            server.prepare_render(*args)
        self.assertEqual(self.read(job)["status"], "budget_stopped")
        self.assertEqual(self.reserved(), 90_000)
        self.assertEqual(server.budget_snapshot()["budgetLedger"]["reservedMicros"], 90_000)
        detail = (self.cache / job / "provider-error.txt").read_text(encoding="utf-8")
        self.assertIn("ElevenLabs", detail)
        self.assertIn("0.0200 USD", detail)
        self.assertIn("0.0100 USD", detail)

    def test_voice_reservation_rechecks_disabled_after_render_start(self):
        job, (_, *args) = self.enqueue()

        def stopped_recording(*recording_args):
            self.enabled(False)
            return self.recording(*recording_args)

        with patch.object(server, "recording", side_effect=stopped_recording):
            server.prepare_render(*args)
        self.assertEqual(self.read(job)["status"], "chat_disabled")
        self.assertEqual(self.reserved(), 0)

    def test_five_failed_directory_creations_release_all_slots_and_next_job_runs(self):
        queued = [self.enqueue(text=f"Svar {n}") for n in range(5)]
        with self.assertRaisesRegex(ValueError, "Kön är full"):
            self.enqueue("Över kögränsen")
        with patch.object(Path, "mkdir", side_effect=OSError("disk unavailable")), \
                patch.object(server, "recording") as recording:
            for job, (_, *args) in queued:
                server.prepare_render(*args)
                self.assertEqual(self.read(job)["status"], "failed")
            recording.assert_not_called()
        self.assertEqual(self.reserved(), 0)
        next_job, (_, *args) = self.enqueue("Lagringen fungerar igen")
        with patch.object(server, "recording", side_effect=self.recording):
            server.prepare_render(*args)
        self.assertEqual(self.read(next_job)["status"], "ready")

    def test_failed_provider_diagnostic_write_still_finishes_job(self):
        job, (_, *args) = self.enqueue()
        with patch.object(server, "recording", side_effect=server.ProviderIssue("ElevenLabs", "Testfel")), \
                patch.object(Path, "write_text", side_effect=OSError("disk full")):
            server.prepare_render(*args)
        self.assertEqual(self.read(job)["status"], "failed")

    def test_activity_that_read_enabled_before_admin_stop_is_rejected_at_reservation(self):
        worker = cloud.WarmWorker(None, server.reserve_warm_time, factory=Mock())
        try:
            # Commit the admin change after the handler's read. Exercise the
            # real SQLite transaction even though this activity saw the old value.
            def read_then_disable():
                old = {**self.cfg, "method": "musetalk"}
                self.enabled(False)
                return old

            handler = Mock(path="/api/alina/activity", headers={"Content-Length": "2"},
                           rfile=BytesIO(b"{}"))
            handler.write_allowed.return_value = True
            with patch.object(server, "worker", worker), \
                    patch.object(server, "settings", side_effect=read_then_disable):
                server.Handler.do_POST(handler)
            self.assertEqual(handler.send_json.call_args.args[0], 409)
            self.assertEqual(self.reserved(), 0)
            self.assertEqual(worker.status()["status"], "sleeping")
            worker.factory.assert_not_called()
        finally:
            worker.close()

    def post_speech(self, body, *, audition=False):
        data = json.dumps(body).encode()
        h = Mock(path="/api/alina/audition" if audition else "/api/alina/speech",
                 headers={"Content-Length": str(len(data))}, rfile=BytesIO(data))
        h.write_allowed.return_value = h.bridge.return_value = True
        h.owner.return_value = "account-test"
        server.Handler.do_POST(h)
        status, result = h.send_json.call_args.args
        self.assertEqual(status, 200, result)
        return result

    def test_automatic_personal_welcome_uses_visemes_and_explicit_audition_can_render(self):
        with patch.object(server, "settings", return_value={**self.cfg, "method": "musetalk"}):
            for audition, expected in [(False, "visemes"), (True, "musetalk")]:
                self.post_speech({"kind": "welcome", "name": "Robin"}, audition=audition)
                _, _, _, cfg, _, keep_for_reply = self.pool.call_args.args
                self.assertEqual(cfg["method"], expected)
                if audition:
                    self.assertFalse(keep_for_reply)
        self.worker.retain_for_reply.assert_not_called()

    def test_cached_reply_retains_only_an_existing_gpu_within_budget(self):
        with closing(server.db()) as cx, cx:
            cx.execute("INSERT INTO settings VALUES(1,?)", (json.dumps({"method": "musetalk"}),))
        phrase = {"kind": "reply", "text": "Samma svar"}
        job = self.post_speech(phrase)["id"]
        folder = self.cache / job
        folder.mkdir()
        (folder / "talk.mp4").touch()
        with closing(server.db()) as cx, cx:
            cx.execute("UPDATE jobs SET status='ready' WHERE id=?", (job,))
        self.pool.reset_mock()
        with patch.object(cloud.threading, "Thread"), patch.object(cloud.time, "monotonic", return_value=1000):
            worker = cloud.WarmWorker(None, server.reserve_warm_time)
            with patch.object(server, "worker", worker):
                self.assertTrue(self.post_speech(phrase)["videoCached"])
                self.assertEqual((worker.until, self.reserved()), (0, 0))
                worker.state, worker.until, worker.paid_until = "ready", 1050, 1060
                with patch.object(server, "MONTHLY_LIMIT", 0):
                    self.assertTrue(self.post_speech(phrase)["videoCached"])
                self.assertEqual((worker.until, self.reserved()), (1050, 0))
                self.assertTrue(self.post_speech(phrase)["videoCached"])
                self.assertEqual(worker.until, 1900)
                self.assertGreater(self.reserved(), 0)
        self.pool.assert_not_called()

    def test_long_voice_preparation_hands_one_funded_pod_to_the_render_queue(self):
        job, (_, *args) = self.enqueue(method="musetalk")
        args[2]["idleMinutes"] = 1
        parked, heartbeat = threading.Event(), threading.Event()
        pod = Mock()
        pod.start.return_value = 0.01
        pod.request.side_effect = lambda *_args, **_kwargs: heartbeat.set()

        def render(folder):
            (folder / "ready.json").write_text('{"gpu":"test"}')
            return 0.02

        pod.render.side_effect = render
        factory = Mock(return_value=pod)
        with patch.object(cloud, "time", wraps=cloud.time) as clock:
            clock.monotonic.return_value = 1000
            worker = cloud.WarmWorker(None, server.reserve_warm_time, factory=factory)
            wait = worker.condition.wait

            def wait_until_woken(timeout=None):
                if worker.state == "ready":
                    parked.set()
                return wait(timeout)

            def recording(*voice_args):
                self.assertTrue(parked.wait(3))
                with worker.condition:
                    clock.monotonic.return_value = 1061
                    worker.condition.notify_all()
                self.assertTrue(heartbeat.wait(3))
                return self.recording(*voice_args)
            try:
                with patch.object(worker.condition, "wait", side_effect=wait_until_woken), \
                        patch.object(server, "worker", worker), \
                        patch.object(server, "recording", side_effect=recording), \
                        patch.object(server, "model_face"), \
                        patch.object(server, "compose_job", return_value={"patchSeconds": 0}):
                    server.prepare_render(*args)
                self.assertEqual(self.read(job)["status"], "ready")
                self.assertAlmostEqual(self.read(job)["gpu"], 1320 / 3600)
                factory.assert_called_once()
                pod.render.assert_called_once_with(self.cache / job)
                self.assertEqual(worker.preparations, {})
            finally:
                worker.close()

    def test_failed_voice_preparation_releases_its_gpu_hold(self):
        job, (_, *args) = self.enqueue(method="musetalk")
        with patch.object(server, "recording", side_effect=server.ProviderIssue("ElevenLabs", "Testfel")):
            server.prepare_render(*args)
        self.assertEqual(self.read(job)["status"], "failed")
        self.worker.finish_preparation.assert_called_once_with(self.cache / job)
        self.worker.render.assert_not_called()

    def test_legacy_jobs_migrate_as_automatic_without_granting_audition(self):
        with closing(server.db()) as cx, cx:
            cx.execute("DROP TABLE jobs")
            cx.execute("CREATE TABLE jobs(id TEXT PRIMARY KEY,digest TEXT,owner TEXT,status TEXT,gpu REAL,voice REAL,created REAL,spoken TEXT)")
            cx.execute("INSERT INTO jobs VALUES('legacy','old','account-test','ready',0,0,0,NULL)")
        server.initialize()
        server.worker.close()
        # Even after the new initializer, the previous server's positional INSERT still works.
        with closing(server.db()) as cx, cx:
            cx.execute("INSERT INTO jobs VALUES('rollback','old','account-test','ready',0,0,0,NULL)")
        self.assertEqual(self.read("legacy")["audition"], 0)
        self.assertEqual(self.read("rollback")["audition"], 0)
        self.enabled(False)
        with patch.object(server, "recording") as recording:
            server.prepare_render("legacy", "Äldre jobb", self.cfg, "old")
            recording.assert_not_called()
        self.assertEqual(self.read("legacy")["status"], "chat_disabled")
        self.assertEqual(self.reserved(), 0)
