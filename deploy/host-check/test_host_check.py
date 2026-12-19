import unittest

from host_check import check_level, check_units, unit_dir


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


if __name__ == "__main__":
    unittest.main()
