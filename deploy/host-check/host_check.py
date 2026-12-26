#!/usr/bin/env python3
"""서버 상태 점검: 서비스 멈춤·재시작, 디스크, 메모리, 스왑, CPU 를 Slack 으로 알리고, 하루 한 번 사용량을 요약한다.

systemd 타이머가 1분마다 한 번 실행한다(상주 메모리 없음). 표준 라이브러리만 쓴다.
다른 사용자의 user 유닛은 systemctl 로 볼 수 없어서 누구나 읽을 수 있는 cgroup 파일로 본다.
읽기만 하고 서비스에 신호를 보내지 않는다.
"""
import json
import os
import sys
import time
import urllib.request

CGROUP = "/sys/fs/cgroup"
DOWN_CHECKS = 2  # 연속 이 횟수만큼 안 보이면 멈춘 것으로 본다 (배포 중 짧은 재시작 무시)


def unit_dir(spec, root=CGROUP):
    """'1001:bot' 은 uid 1001 의 user 유닛, 'sshd' 는 시스템 유닛."""
    uid, sep, name = spec.partition(":")
    if sep:
        return f"{root}/user.slice/user-{uid}.slice/user@{uid}.service/app.slice/{name}.service"
    return f"{root}/system.slice/{spec}.service"


def started_at(path, proc="/proc"):
    """유닛에서 가장 오래된 프로세스의 시작 시각(부팅 후 tick). 프로세스가 없으면 None."""
    try:
        with open(f"{path}/cgroup.procs") as f:
            pids = f.read().split()
    except OSError:
        return None
    starts = []
    for pid in pids:
        try:
            with open(f"{proc}/{pid}/stat") as f:
                starts.append(int(f.read().rpartition(")")[2].split()[19]))
        except OSError:
            pass
    return min(starts) if starts else None


def check_units(starts, prev):
    """starts: {유닛: 시작 시각 또는 None}. (알림, 다음 상태)를 돌려준다."""
    msgs, state = [], {}
    for spec, start in starts.items():
        name, old = spec.rpartition(":")[2], prev.get(spec, {})
        missed = 0 if start is not None else old.get("missed", 0) + 1
        down = old.get("down", False)
        if missed >= DOWN_CHECKS and not down:
            down = True
            msgs.append(f":red_circle: 서비스 {name} 가 실행 중이 아니에요.")
        elif start is not None and down:
            down = False
            msgs.append(f":large_green_circle: 서비스 {name} 가 다시 실행 중이에요.")
        elif start is not None and old.get("start") not in (None, start):
            msgs.append(f":arrows_counterclockwise: 서비스 {name} 가 재시작됐어요.")
        state[spec] = {"start": old.get("start") if start is None else start, "missed": missed, "down": down}
    return msgs, state


def check_level(bad, was, on, off):
    return [on] if bad and not was else [off] if was and not bad else []


def disk_used_pct(path="/"):
    s = os.statvfs(path)
    return 100 - s.f_bavail / s.f_blocks * 100


def mem_pcts(path="/proc/meminfo"):
    """(남은 메모리 %, 스왑 사용률 %). 스왑이 없는 서버는 스왑이 None."""
    with open(path) as f:
        m = {k: int(v.split()[0]) for k, v in (line.split(":", 1) for line in f)}
    total = m.get("SwapTotal", 0)
    swap = 100 - m["SwapFree"] / total * 100 if total else None
    return m["MemAvailable"] / m["MemTotal"] * 100, swap


def cpu_ticks(path="/proc/stat"):
    """부팅 후 누적 [바쁜 tick, 전체 tick]."""
    with open(path) as f:
        t = [int(v) for v in f.readline().split()[1:9]]  # user nice system idle iowait irq softirq steal
    return [sum(t) - t[3] - t[4], sum(t)]


def cpu_pct(samples, now, minutes):
    """실행마다 표본을 하나씩 모은다. (최근 minutes 번 실행의 평균 % 또는 아직 모자라면 None, 다음 표본)."""
    if samples and now[1] <= samples[-1][1]:  # 재부팅
        samples = []
    samples = (samples + [now])[-(minutes + 1):]
    if len(samples) <= minutes:
        return None, samples
    old = samples[0]
    return (now[0] - old[0]) / (now[1] - old[1]) * 100, samples


def add_stat(stat, value):
    """하루 통계 [횟수, 합, 최저, 최고] 에 값을 더한다."""
    n, total, low, high = stat or [0, 0, value, value]
    return [n + 1, total + value, min(low, value), max(high, value)]


def daily(prev, cpu, mem, now, hour):
    """매일 hour 시(KST)가 지난 첫 실행에 요약을 돌려주고 새로 모은다. (글 목록, 다음 상태)."""
    kst = time.gmtime(now + 9 * 3600)
    today = time.strftime("%Y-%m-%d", kst)
    due = kst.tm_hour >= hour
    if "sent" not in prev:  # 처음 실행: 오늘 시각이 지났으면 내일부터 보낸다
        prev = {"sent": today if due else ""}
    state = {"sent": prev["sent"], "mem": add_stat(prev.get("mem"), mem), "cpu": prev.get("cpu") if cpu is None else add_stat(prev.get("cpu"), cpu)}
    if not due or state["sent"] == today:
        return [], state
    c, m = state["cpu"], state["mem"]
    cpu_text = f"CPU 평균 {c[1] / c[0]:.0f}%, 최고 {c[3]:.0f}% · " if c else ""
    return [f":bar_chart: 일일 요약 {cpu_text}남은 메모리 평균 {m[1] / m[0]:.0f}%, 최저 {m[2]:.0f}%"], {"sent": today}


def send(webhook, text):
    if not webhook:
        print("[dry-run]", text)
        return
    req = urllib.request.Request(webhook, json.dumps({"text": text}).encode(), {"Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=10).close()


def main():
    env = os.environ.get
    server, webhook = env("SERVER_NAME") or os.uname().nodename, env("SLACK_WEBHOOK_URL", "")
    if "--test" in sys.argv:
        send(webhook, f":white_check_mark: *[{server}]* host-check 테스트 메시지예요.")
        return
    path = env("STATE_FILE") or "/var/lib/host-check/state.json"
    try:
        with open(path) as f:
            prev = json.load(f)
    except (OSError, ValueError):
        prev = {}
    starts = {u: started_at(unit_dir(u)) for u in env("WATCH_UNITS", "").split()}
    msgs, units = check_units(starts, prev.get("units", {}))
    disk, (mem, swap) = disk_used_pct(), mem_pcts()
    disk_bad = disk >= float(env("DISK_ALERT_PCT") or 85)
    mem_bad = mem <= float(env("MEM_ALERT_PCT") or 10)
    msgs += check_level(disk_bad, prev.get("disk", False), f":floppy_disk: 디스크 사용률 {disk:.0f}%.", f":white_check_mark: 디스크 사용률이 {disk:.0f}%로 내려왔어요.")
    msgs += check_level(mem_bad, prev.get("mem", False), f":warning: 남은 메모리 {mem:.0f}%.", f":white_check_mark: 남은 메모리가 {mem:.0f}%로 회복됐어요.")
    swap_bad = swap is not None and swap >= float(env("SWAP_ALERT_PCT") or 50)
    if swap is not None:
        msgs += check_level(swap_bad, prev.get("swap", False), f":warning: 스왑 사용률 {swap:.0f}%. 메모리가 새는 서비스가 있는지 확인해 보세요.", f":white_check_mark: 스왑 사용률이 {swap:.0f}%로 내려왔어요.")
    minutes, cpu_limit = int(env("CPU_ALERT_MINUTES") or 10), float(env("CPU_ALERT_PCT") or 45)
    cpu, samples = cpu_pct(prev.get("cpu_samples", []), cpu_ticks(), minutes)
    cpu_was = prev.get("cpu", False)
    cpu_bad = cpu_was
    if cpu is not None:
        cpu_bad = cpu >= (cpu_limit - 10 if cpu_was else cpu_limit)  # 10%p 내려와야 풀린다 (기준 근처 반복 알림 방지)
        msgs += check_level(cpu_bad, cpu_was, f":fire: CPU 가 최근 {minutes}분 평균 {cpu:.0f}%예요. 오래 도는 작업이 있는지 확인해 보세요.", f":white_check_mark: CPU 가 {cpu:.0f}%로 내려왔어요.")
    summary, day = daily(prev.get("daily", {}), cpu, mem, time.time(), int(env("DAILY_HOUR_KST") or 9))
    msgs += summary
    if msgs:
        send(webhook, f"*[{server}]*\n" + "\n".join(msgs))
    # 전송에 실패하면 예외로 끝나 상태를 저장하지 않는다 → 다음 실행이 다시 알린다
    with open(path + ".tmp", "w") as f:
        json.dump({"units": units, "disk": disk_bad, "mem": mem_bad, "swap": swap_bad, "cpu": cpu_bad, "cpu_samples": samples, "daily": day}, f)
    os.replace(path + ".tmp", path)


if __name__ == "__main__":
    main()
