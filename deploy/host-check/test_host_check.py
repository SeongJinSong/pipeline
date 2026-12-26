import json
import os
import tempfile
import unittest
from unittest import mock

import host_check
from host_check import check_level, check_units, mem_pcts, unit_dir


class UnitsTest(unittest.TestCase):
    def run_checks(self, *starts):
        out, state = [], {}
        for s in starts:
            msgs, state = check_units({"1001:bot": s}, state)
            out.append(msgs)
        return out

    def test_steady_is_silent(self):
        self.assertEqual(self.run_checks(5, 5, 5), [[], [], []])

    def test_down_alerts_once_then_recovers(self):
        r = self.run_checks(5, None, None, None, 9, 9)
        self.assertEqual([len(m) for m in r], [0, 0, 1, 0, 1, 0])
        self.assertIn("실행 중이 아니에요", r[2][0])
        self.assertIn("다시 실행", r[4][0])

    def test_restart_between_checks(self):
        self.assertIn("재시작", self.run_checks(5, 9)[1][0])

    def test_short_gap_reports_restart_only(self):
        self.assertEqual([len(m) for m in self.run_checks(5, None, 9)], [0, 0, 1])

    def test_down_from_first_run(self):
        self.assertEqual([len(m) for m in self.run_checks(None, None, None)], [0, 1, 0])


class OtherTest(unittest.TestCase):
    def test_level_edges(self):
        self.assertEqual([check_level(b, w, "on", "off") for b, w in [(0, 0), (1, 0), (1, 1), (0, 1)]], [[], ["on"], [], ["off"]])

    def test_unit_dir(self):
        self.assertTrue(unit_dir("1001:bot", "/r").endswith("/user@1001.service/app.slice/bot.service"))
        self.assertEqual(unit_dir("sshd", "/r"), "/r/system.slice/sshd.service")


class SwapTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name

    def meminfo(self, total, free):
        path = f"{self.dir}/meminfo"
        with open(path, "w") as f:
            f.write(f"MemTotal: 1000 kB\nMemAvailable: 400 kB\nSwapTotal: {total} kB\nSwapFree: {free} kB\n")
        return path

    def test_mem_pcts(self):
        self.assertEqual(mem_pcts(self.meminfo(1000, 250)), (40, 75))
        self.assertEqual(mem_pcts(self.meminfo(0, 0)), (40, None))

    def run_main(self, swaps, send=None, **env):
        """스왑 사용률을 차례로 주고 main 을 돌려 보낸 글을 모은다."""
        out = []
        env = {"STATE_FILE": f"{self.dir}/state.json", "SERVER_NAME": "s", **env}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch("sys.argv", ["host_check.py"]), \
             mock.patch.object(host_check, "disk_used_pct", return_value=10), \
             mock.patch.object(host_check, "send", send or (lambda _, text: out.append(text))):
            for swap in swaps:
                before = len(out)
                with mock.patch.object(host_check, "mem_pcts", return_value=(50, swap)):
                    host_check.main()
                if len(out) == before:
                    out.append("")
        return out

    def test_alerts_once_then_recovers(self):
        r = self.run_main([49.9, 50, 80, 30, 30])
        self.assertEqual([bool(m) for m in r], [False, True, False, True, False])
        self.assertIn("스왑 사용률 50%", r[1])
        self.assertIn("내려왔어요", r[3])

    def test_no_swap_is_silent(self):
        self.assertEqual(self.run_main([None, None]), ["", ""])

    def test_threshold_from_env(self):
        self.assertTrue(self.run_main([30], SWAP_ALERT_PCT="20")[0])

    def test_state_from_old_version(self):
        with open(f"{self.dir}/state.json", "w") as f:
            json.dump({"units": {}, "disk": False, "mem": False}, f)
        self.assertEqual([bool(m) for m in self.run_main([60, 60])], [True, False])

    def test_failed_send_retries_next_run(self):
        with self.assertRaises(OSError):
            self.run_main([60], send=mock.Mock(side_effect=OSError))
        self.assertTrue(self.run_main([60])[0])


class CpuTest(unittest.TestCase):
    def test_ticks(self):
        with tempfile.NamedTemporaryFile("w") as f:
            f.write("cpu  10 1 5 80 4 0 0 0 0 0\ncpu0 1 1 1 1 1 1 1 1 0 0\n")
            f.flush()
            self.assertEqual(host_check.cpu_ticks(f.name), [16, 100])

    def run_main(self, busy, **env):
        """1분(100 tick)마다의 사용률을 차례로 주고 보낸 글을 모은다."""
        out, ticks = [], [0, 0]
        with tempfile.TemporaryDirectory() as d:
            env = {"STATE_FILE": f"{d}/s.json", "SERVER_NAME": "s", "CPU_ALERT_MINUTES": "3", "CPU_ALERT_PCT": "80", **env}
            with mock.patch.dict(os.environ, env, clear=True), mock.patch("sys.argv", ["host_check.py"]), \
                 mock.patch.object(host_check, "disk_used_pct", return_value=10), \
                 mock.patch.object(host_check, "mem_pcts", return_value=(50, None)), \
                 mock.patch.object(host_check, "send", lambda _, text: out.append(text)):
                for b in busy:
                    # 음수는 재부팅
                    ticks = [0, 0] if b < 0 else [ticks[0] + b, ticks[1] + 100]
                    n = len(out)
                    with mock.patch.object(host_check, "cpu_ticks", return_value=ticks):
                        host_check.main()
                    if len(out) == n:
                        out.append("")
        return [bool(m) for m in out]

    def test_short_spike_is_silent(self):
        self.assertFalse(any(self.run_main([5, 5, 5, 100, 100, 5, 5, 5])))

    def test_sustained_alerts_once_then_recovers(self):
        self.assertEqual(self.run_main([90, 90, 90, 90, 90, 75, 75, 75, 0]), [False] * 3 + [True] + [False] * 4 + [True])

    def test_reboot_resets(self):
        self.assertFalse(any(self.run_main([90, 90, 90, -1, 90, 90])))


class DailyTest(unittest.TestCase):
    AT9 = 1798243200  # 2026-12-26 09:00 KST

    def test_sends_once_a_day_at_hour(self):
        h = 3600
        out, state = [], {}
        for t, cpu, mem in [(-2 * h, None, 50), (-h, 2, 40), (0, 4, 30), (60, 90, 5), (23 * h, 10, 20), (24 * h, 20, 40)]:
            msgs, state = host_check.daily(state, cpu, mem, self.AT9 + t, 9)
            out.append(msgs)
        self.assertEqual([len(m) for m in out], [0, 0, 1, 0, 0, 1])
        self.assertIn("CPU 평균 3%, 최고 4% · 남은 메모리 평균 40%, 최저 30%", out[2][0])
        self.assertIn("CPU 평균 40%, 최고 90% · 남은 메모리 평균 22%, 최저 5%", out[5][0])

    def test_first_run_after_hour_waits_for_tomorrow(self):
        msgs, state = host_check.daily({}, 1, 50, self.AT9 + 60, 9)
        self.assertEqual(msgs, [])
        self.assertEqual(len(host_check.daily(state, 1, 50, self.AT9 + 86400, 9)[0]), 1)

    def test_without_cpu_samples(self):
        self.assertIn("일일 요약 남은 메모리", host_check.daily({"sent": ""}, None, 50, self.AT9, 9)[0][0])

    def test_failed_send_retries_next_run(self):
        with tempfile.TemporaryDirectory() as d:
            path, out = f"{d}/s.json", []
            with open(path, "w") as f:
                json.dump({"daily": {"sent": "2026-12-25"}}, f)

            def run(send):
                with mock.patch.dict(os.environ, {"STATE_FILE": path, "SERVER_NAME": "s"}, clear=True), \
                     mock.patch("sys.argv", ["host_check.py"]), mock.patch.object(host_check, "send", send), \
                     mock.patch.object(host_check, "disk_used_pct", return_value=10), \
                     mock.patch.object(host_check, "mem_pcts", return_value=(50, None)), \
                     mock.patch.object(host_check.time, "time", return_value=self.AT9):
                    host_check.main()

            with self.assertRaises(OSError):
                run(mock.Mock(side_effect=OSError))
            run(lambda _, text: out.append(text))
            run(lambda _, text: out.append(text))
            self.assertEqual(len(out), 1)


if __name__ == "__main__":
    unittest.main()
