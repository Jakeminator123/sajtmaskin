"""Exercise the session lifecycle without provisioning cloud resources."""

from concurrent.futures import CancelledError, Future, ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import time
import unittest
from unittest.mock import Mock, patch

import cloud
from cloud import WarmWorker


class FakePod:
    def __init__(self, _directory):
        self.jobs = []
        self.stopped = threading.Event()
        self.started = threading.Event()

    def start(self):
        self.started.set()
        return 0.01

    def request(self, *_args, **_kwargs):
        return {"status": "ready"}

    def render(self, folder):
        self.jobs.append(folder)
        return 0.02

    def close(self):
        self.stopped.set()


class WarmWorkerTests(unittest.TestCase):
    def setUp(self):
        # Lifecycle tests use sub-second leases and fake rendering.
        render_window = patch.object(cloud, "RENDER_SECONDS", 0.04)
        render_window.start()
        self.addCleanup(render_window.stop)
        cold_window = patch.object(cloud, "COLD_SECONDS", 0.04)
        cold_window.start()
        self.addCleanup(cold_window.stop)

    def test_warm_render_uses_paid_time_and_reserves_only_a_missing_tail(self):
        reserve, cold = Mock(), Mock()
        with patch.object(cloud.threading, "Thread"), \
                patch.object(cloud.time, "monotonic", return_value=1000) as clock, \
                patch.object(cloud, "RENDER_SECONDS", 480):
            worker = WarmWorker(None, reserve)
            worker.state = "ready"
            worker.until = worker.paid_until = 2000
            self.assertTrue(worker.ensure_active(600, cold))
            cold.assert_not_called()
            with worker.condition:
                worker._reserve_until(clock.return_value + 480, reserve)
            reserve.assert_not_called()
            clock.return_value = 1700
            with worker.condition:
                worker._reserve_until(clock.return_value + 480, reserve)
                worker._reserve_until(clock.return_value + 480, reserve)
            reserve.assert_called_once_with(180)
            self.assertEqual(worker.paid_until, 2180)
            # Paid rendering time never extends visitor activity or GPU idle time.
            self.assertEqual(worker.until, 2000)

    def test_cold_reservation_precedes_lease_and_a_refusal_cannot_start_gpu(self):
        order = []
        with patch.object(cloud.threading, "Thread"), \
                patch.object(cloud, "COLD_SECONDS", 1116), \
                patch.object(cloud.time, "monotonic", return_value=1000) as clock:
            worker = WarmWorker(None, lambda seconds: order.append(("lease", seconds)))
            self.assertFalse(worker.ensure_active(600, lambda seconds: order.append(("cold", seconds))))
            self.assertEqual(order, [("cold", 1320)])
            paid = worker.paid_until
            clock.return_value = 1060
            self.assertFalse(worker.ensure_active(600, lambda seconds: order.append(("cold", seconds))))
            self.assertEqual(order[-1], ("cold", 0))
            self.assertEqual(worker.paid_until, paid)
            worker.until = worker.paid_until = 0
            worker.state = "sleeping"
            with self.assertRaisesRegex(ValueError, "budget"):
                worker.ensure_active(600, Mock(side_effect=ValueError("budget")))
            self.assertEqual(worker.until, 0)
            self.assertEqual(worker.state, "sleeping")

    def test_activity_buys_the_full_cold_start_once_or_never_activates(self):
        reserve = Mock()
        with patch.object(cloud.threading, "Thread"), \
                patch.object(cloud, "COLD_SECONDS", 1116), \
                patch.object(cloud.time, "monotonic", return_value=1000) as clock:
            worker = WarmWorker(None, reserve, idle_seconds=60)
            worker.activity()
            reserve.assert_called_once_with(1320)
            paid = worker.paid_until
            clock.return_value = 1060
            joined = Mock()
            self.assertFalse(worker.ensure_active(60, joined))
            joined.assert_called_once_with(0)
            self.assertEqual(worker.paid_until, paid)
            denied = WarmWorker(None, Mock(side_effect=ValueError("budget")), idle_seconds=60)
            with self.assertRaisesRegex(ValueError, "budget"):
                denied.activity()
            self.assertEqual((denied.until, denied.paid_until, denied.state), (0, 0, "sleeping"))

    def test_prepaid_activity_rechecks_permission_before_extending_idle_time(self):
        reserve = Mock()
        with patch.object(cloud.threading, "Thread"), \
                patch.object(cloud.time, "monotonic", return_value=1000) as clock:
            worker = WarmWorker(None, reserve, idle_seconds=1)
            worker.activity()
            expires = worker.until
            clock.return_value = 1000.5
            reserve.side_effect = ValueError("disabled")
            with self.assertRaisesRegex(ValueError, "disabled"):
                worker.activity(idle_seconds=2)
            self.assertEqual(worker.idle_seconds, 1)
            reserve.assert_called_with(0)
            self.assertEqual(worker.until, expires)

    def test_preparations_end_independently_and_expire_on_a_hung_synthesizer(self):
        pod = FakePod(None)
        with patch.object(cloud, "PREPARATION_SECONDS", 5), \
                patch.object(cloud.time, "monotonic", return_value=1000) as clock:
            worker = WarmWorker(None, Mock(), factory=lambda _: pod)
            try:
                worker.ensure_active(1, Mock(), preparing_folder="first")
                self.assertTrue(pod.started.wait(3))
                clock.return_value = 1001
                worker.ensure_active(1, Mock(), preparing_folder="second")
                worker.finish_preparation("first")
                self.assertEqual(worker.until, 1001)
                self.assertEqual(worker._active_until(), 1006)
                with worker.condition:
                    clock.return_value = 1006
                    worker.condition.notify_all()
                self.assertTrue(pod.stopped.wait(3))
                self.assertTrue(worker.thread.is_alive())
            finally:
                worker.close()

    def test_pod_construction_error_releases_queued_job_and_manager_recovers(self):
        with TemporaryDirectory() as directory:
            bad_path = Path(directory) / "not-a-directory"
            bad_path.touch()
            pod = FakePod(None)

            def factory(target):
                if target.is_file():
                    return cloud.RemotePod(target)
                return pod

            worker = WarmWorker(bad_path, Mock(), factory=factory)
            try:
                # If the manager ever dies again, fail in seconds instead of
                # waiting for the real 16-minute render timeout.
                attempt = Future()
                wait = attempt.result
                with patch.object(cloud, "Future", return_value=attempt), \
                        patch.object(attempt, "result", side_effect=lambda **_: wait(timeout=3)), \
                        self.assertRaises(FileExistsError):
                    worker.render("first")
                self.assertTrue(worker.thread.is_alive())
                bad_path.unlink()
                self.assertEqual(worker.render("second"), 0.02)
                self.assertEqual(pod.jobs, ["second"])
            finally:
                worker.close()

    def test_new_activation_during_idle_or_failed_cleanup_keeps_its_paid_time(self):
        for failed in (False, True):
            with self.subTest(failed=failed):
                cleanup, release = threading.Event(), threading.Event()

                class Retiring(FakePod):
                    def render(self, folder):
                        raise RuntimeError("provider failed")

                    def close(self):
                        cleanup.set()
                        release.wait(4)
                        super().close()

                old, new = Retiring(None), FakePod(None)
                pods = [old, new]
                reserved = []
                worker = WarmWorker(None, reserved.append, idle_seconds=600 if failed else 0.02,
                                    factory=lambda _: pods.pop(0))
                try:
                    worker.activity()
                    if failed:
                        with self.assertRaisesRegex(RuntimeError, "provider failed"):
                            worker.render("failed")
                    self.assertTrue(cleanup.wait(3))
                    self.assertEqual(worker.status()["status"], "cooling")
                    worker.activity(600)
                    paid = worker.paid_until
                    self.assertEqual(len(reserved), 2)
                    release.set()
                    self.assertTrue(new.started.wait(3))
                    self.assertEqual(worker.render("next-pod"), 0.02)
                    self.assertEqual(worker.paid_until, paid)
                    self.assertEqual(len(reserved), 2)
                    self.assertEqual(new.jobs, ["next-pod"])
                finally:
                    release.set()
                    worker.close()

    def test_two_jobs_share_one_funded_start_while_old_pod_closes_past_idle(self):
        cleanup, release = threading.Event(), threading.Event()
        reservations = []

        class SlowClose(FakePod):
            def close(self):
                cleanup.set()
                release.wait(5)
                super().close()

        def reserve(seconds):
            if sum(reservations) + seconds > 0.74 * 3600:
                raise ValueError("budget")
            reservations.append(seconds)

        old, new = SlowClose(None), FakePod(None)
        pods = [old, new]
        with patch.object(cloud, "COLD_SECONDS", 1116), \
                patch.object(cloud.time, "monotonic", return_value=1000) as clock:
            worker = WarmWorker(None, reserve, idle_seconds=60, factory=lambda _: pods.pop(0))
            try:
                worker.activity()
                self.assertTrue(old.started.wait(3))
                with worker.condition:
                    clock.return_value = 1061
                    worker.condition.notify_all()
                self.assertTrue(cleanup.wait(3))
                with ThreadPoolExecutor(2) as pool:
                    first = pool.submit(worker.render, "next-a", reserve)
                    with worker.condition:
                        self.assertTrue(worker.condition.wait_for(lambda: len(worker.queue) == 1, timeout=3))
                        paid = worker.paid_until
                        clock.return_value = 1122
                    second = pool.submit(worker.render, "next-b", reserve)
                    with worker.condition:
                        self.assertTrue(worker.condition.wait_for(
                            lambda: len(worker.queue) == 2 or second.done(), timeout=3))
                        self.assertEqual(len(worker.queue), 2)
                        self.assertEqual(worker.paid_until, paid)
                    self.assertEqual([s for s in reservations if s], [1320, 1320])
                    release.set()
                    self.assertEqual(first.result(3), 0.02)
                    self.assertEqual(second.result(3), 0.02)
                self.assertEqual(new.jobs, ["next-a", "next-b"])
                self.assertEqual([s for s in reservations if s], [1320, 1320])
            finally:
                release.set()
                worker.close()

    def test_timed_out_queued_job_is_cancelled_before_reservation_or_provider(self):
        active, release = threading.Event(), threading.Event()

        class Busy(FakePod):
            def render(self, folder):
                active.set()
                release.wait(3)
                return super().render(folder)

        pod = Busy(None)
        worker = WarmWorker(None, Mock(), idle_seconds=600, factory=lambda _: pod)
        late, reserve_late = Future(), Mock()
        original_result = late.result
        try:
            worker.activity()
            with ThreadPoolExecutor(1) as pool:
                first = pool.submit(worker.render, "first")
                self.assertTrue(active.wait(3))
                with patch.object(cloud, "Future", return_value=late), \
                        patch.object(late, "result", side_effect=lambda **_: original_result(timeout=0.01)):
                    with self.assertRaises(TimeoutError):
                        worker.render("too-late", reserve_late)
                self.assertTrue(late.cancelled())
                release.set()
                self.assertEqual(first.result(3), 0.02)
            self.assertEqual(worker.render("after-timeout"), 0.02)
            reserve_late.assert_called_once_with(0)
            self.assertEqual(pod.jobs, ["first", "after-timeout"])
        finally:
            release.set()
            worker.close()

    def test_cancelled_queue_does_not_start_a_pod_during_shutdown(self):
        factory = Mock(side_effect=AssertionError("unexpected GPU"))
        with patch.object(cloud.threading, "Thread"):
            worker = WarmWorker(None, Mock(), factory=factory)
        cancelled = Future()
        cancelled.cancel()
        worker.queue.append(("too-late", cancelled, None, None))
        worker.closing = True
        worker._manage()
        factory.assert_not_called()
        self.assertEqual(len(worker.queue), 0)

    def test_cancel_racing_with_failure_retirement_still_closes_pod_and_keeps_manager_alive(self):
        active, fail, boundary, cancel_finished = [threading.Event() for _ in range(4)]

        class FailingPod(FakePod):
            def render(self, folder):
                active.set()
                fail.wait(3)
                raise RuntimeError("provider failed")

        class RacingFuture(Future):
            def cancelled(self):
                # Reproduce cancellation immediately after the old non-atomic
                # state check, before the manager could set the exception.
                was_cancelled = super().cancelled()
                boundary.set()
                cancel_finished.wait(3)
                return was_cancelled

            def set_running_or_notify_cancel(self):
                boundary.set()
                cancel_finished.wait(3)
                return super().set_running_or_notify_cancel()

        old, new = FailingPod(None), FakePod(None)
        pods = [old, new]
        queued = RacingFuture()
        worker = WarmWorker(None, Mock(), idle_seconds=600, factory=lambda _: pods.pop(0))
        try:
            worker.activity()
            with ThreadPoolExecutor(2) as pool:
                first = pool.submit(worker.render, "failure")
                self.assertTrue(active.wait(3))
                with patch.object(cloud, "Future", return_value=queued):
                    second = pool.submit(worker.render, "queued")
                    deadline = time.monotonic() + 3
                    while True:
                        with worker.condition:
                            if worker.queue:
                                break
                        if time.monotonic() > deadline:
                            self.fail("Second render did not queue")
                        time.sleep(0.01)
                fail.set()
                self.assertTrue(boundary.wait(3))
                self.assertTrue(queued.cancel())
                cancel_finished.set()
                with self.assertRaisesRegex(RuntimeError, "provider failed"):
                    first.result(3)
                with self.assertRaises(CancelledError):
                    second.result(3)
            self.assertTrue(old.stopped.wait(3))
            self.assertTrue(worker.thread.is_alive())
            worker.activity()
            self.assertEqual(worker.render("after-failure"), 0.02)
            self.assertEqual(new.jobs, ["after-failure"])
        finally:
            fail.set()
            cancel_finished.set()
            worker.close()

    def test_expired_job_checks_permission_before_waking_a_new_gpu(self):
        reserve = Mock(side_effect=ValueError("disabled"))
        with patch.object(cloud.threading, "Thread"), \
                patch.object(cloud.time, "monotonic", return_value=1000):
            worker = WarmWorker(None, Mock())
            with self.assertRaisesRegex(ValueError, "disabled"):
                worker.render("late", reserve)
            self.assertEqual(len(worker.queue), 0)
            self.assertEqual(worker.until, 0)
            self.assertEqual(worker.paid_until, 0)
            self.assertEqual(worker.state, "sleeping")

    def test_cold_start_and_long_idle_reserve_atomically_before_activation(self):
        lease = Mock()
        checks = []
        held = [0]

        def reserve_job(seconds):
            checks.append(seconds)
            if held[0] + seconds / 3600 > 0.40:
                raise ValueError("budget")
            held[0] += seconds / 3600

        with patch.object(cloud.threading, "Thread"), \
                patch.object(cloud.time, "monotonic", return_value=1000):
            worker = WarmWorker(None, lease)
            with self.assertRaisesRegex(ValueError, "budget"):
                worker.ensure_active(1800, reserve_job)
            self.assertEqual(checks, [1980])
            self.assertEqual(held[0], 0)
            self.assertEqual(worker.until, 0)
            self.assertEqual(worker.paid_until, 0)
            self.assertEqual(worker.state, "sleeping")
            lease.assert_not_called()

    def test_render_start_reserves_long_idle_atomically_too(self):
        reserve = Mock(side_effect=ValueError("budget"))
        with patch.object(cloud.threading, "Thread"), \
                patch.object(cloud.time, "monotonic", return_value=1000):
            worker = WarmWorker(None, Mock(), idle_seconds=1800)
            with self.assertRaisesRegex(ValueError, "budget"):
                worker.render("long-idle", reserve)
            reserve.assert_called_once_with(1980)
            self.assertEqual(worker.paid_until, 0)
            self.assertEqual(worker.until, 0)
            self.assertEqual(len(worker.queue), 0)

    def test_denied_warm_job_leaves_another_queued_audition_and_paid_gpu_available(self):
        active, release = threading.Event(), threading.Event()
        enabled = [True]
        requested = []
        audition = Mock()

        class Busy(FakePod):
            def render(self, folder):
                active.set()
                release.wait(3)
                return super().render(folder)

        def reserve_job(seconds):
            requested.append(seconds)
            if not enabled[0]:
                raise ValueError("disabled")

        pod = Busy(None)
        reservations = []
        worker = WarmWorker(None, reservations.append, idle_seconds=600, factory=lambda _: pod)
        try:
            worker.activity()
            with ThreadPoolExecutor(3) as pool:
                first = pool.submit(worker.render, "first", reserve_job)
                self.assertTrue(active.wait(3))
                second = pool.submit(worker.render, "second", reserve_job)
                third = pool.submit(worker.render, "audition", audition)
                deadline = time.monotonic() + 3
                while True:
                    with worker.condition:
                        if len(worker.queue) == 2:
                            break
                    if time.monotonic() > deadline:
                        self.fail("Second render did not queue")
                    time.sleep(0.01)
                enabled[0] = False
                release.set()
                self.assertEqual(first.result(3), 0.02)
                with self.assertRaisesRegex(ValueError, "disabled"):
                    second.result(3)
                self.assertEqual(third.result(3), 0.02)
            self.assertEqual(pod.jobs, ["first", "audition"])
            self.assertEqual(reservations, [780])
            self.assertEqual(requested, [0, 0, 0, 0])
            self.assertEqual(audition.call_count, 2)
            self.assertTrue(all(call.args == (0,) for call in audition.call_args_list))
            self.assertFalse(pod.stopped.is_set())
        finally:
            release.set()
            worker.close()

    def test_queued_render_reserves_missing_time_before_provider_and_stops_on_refusal(self):
        pod = FakePod(None)
        reservations = []

        def reserve(seconds):
            reservations.append(seconds)
            if len(reservations) > 1:
                raise ValueError("budget")

        with patch.object(cloud, "RENDER_SECONDS", 480):
            worker = WarmWorker(None, reserve, idle_seconds=0.4, factory=lambda _: pod)
            try:
                with self.assertRaisesRegex(ValueError, "budget"):
                    worker.render("unfunded")
                self.assertTrue(pod.stopped.wait(3))
                self.assertEqual(pod.jobs, [])
                self.assertEqual(reservations[0], 240)
                self.assertGreater(reservations[1], 0)
            finally:
                worker.close()

    def test_overlapping_visitors_share_one_pod_then_wake_a_new_one(self):
        pods, reserved = [], []

        def create(directory):
            pod = FakePod(directory)
            pods.append(pod)
            return pod

        worker = WarmWorker(None, reserved.append, idle_seconds=0.4, factory=create)
        try:
            with ThreadPoolExecutor(4) as visitors:
                list(visitors.map(lambda _: worker.activity(), range(4)))
            self.assertEqual(worker.render("visitor-a"), 0.02)
            worker.activity()
            self.assertEqual(worker.render("visitor-b"), 0.02)
            expires = worker.until
            self.assertTrue(worker.ensure_active(worker.idle_seconds))
            self.assertEqual(worker.until, expires)
            self.assertEqual(len(pods), 1)
            self.assertEqual(pods[0].jobs, ["visitor-a", "visitor-b"])
            self.assertEqual(len([seconds for seconds in reserved if seconds]), 1)
            # Reading status never extends the lease.
            limit = time.monotonic() + 3
            while not pods[0].stopped.wait(0.04):
                worker.status()
                if time.monotonic() > limit:
                    self.fail("Expired worker kept running")
            worker.activity()
            self.assertEqual(worker.render("after-sleep"), 0.02)
            self.assertEqual(len(pods), 2)
        finally:
            worker.close()
        self.assertTrue(pods[-1].stopped.is_set())

    def test_budget_refusal_never_starts_a_worker(self):
        def no_budget(_seconds):
            raise ValueError("budget")

        worker = WarmWorker(
            None, no_budget, factory=lambda _: self.fail("unexpected GPU")
        )
        try:
            with self.assertRaises(ValueError):
                worker.activity()
            self.assertEqual(worker.status()["status"], "sleeping")
        finally:
            worker.close()

    def test_conversation_reply_buys_idle_time_after_long_inference_or_returns_clip_on_refusal(self):
        for denied in (False, True):
            with self.subTest(denied=denied), patch.object(cloud, "time", wraps=time) as clock:
                clock.monotonic.return_value = 1000
                pod = FakePod(None)
                billed = []
                def inference(folder):
                    clock.monotonic.return_value = 1100
                    return 1.2
                def reserve(seconds):
                    if denied:
                        raise ValueError("paused or budget full")
                    billed.append(seconds)
                pod.render = inference
                worker = WarmWorker(None, reserve, idle_seconds=60, factory=lambda _: pod)
                try:
                    # A job-specific reservation pays for inference. Retention
                    # uses the current studio permission/budget separately.
                    self.assertEqual(worker.render("reply", Mock(), reply_idle_seconds=900), 1.2)
                    if denied:
                        self.assertTrue(pod.stopped.wait(3))
                        self.assertEqual(billed, [])
                    else:
                        self.assertEqual(worker.until, 2000)
                        self.assertTrue(billed)
                        self.assertFalse(pod.stopped.is_set())
                finally:
                    worker.close()

    def test_expiry_during_a_render_waits_for_the_finished_clip(self):
        active, release = threading.Event(), threading.Event()

        class Busy(FakePod):
            def render(self, folder):
                active.set()
                release.wait(4)
                return super().render(folder)

        pod = Busy(None)
        worker = WarmWorker(
            None, lambda _: None, idle_seconds=0.08, factory=lambda _: pod
        )
        try:
            with ThreadPoolExecutor(1) as pool:
                work = pool.submit(worker.render, "pending")
                self.assertTrue(active.wait(3))
                self.assertFalse(pod.stopped.wait(0.16))
                release.set()
                self.assertEqual(work.result(3), 0.02)
                self.assertTrue(pod.stopped.wait(3))
        finally:
            release.set()
            worker.close()


if __name__ == "__main__":
    unittest.main()
