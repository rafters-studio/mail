#!/usr/bin/env python3
# The kill test (FR-MAIL-053-c13). 10,000 messages are expunged, and the process tree under wrangler
# dev is killed three times during the erase. After each restart nothing calls the mailbox object, so
# only its alarm can carry on. It waits on events, never on a set time (NFR-MAIL-004): it fails only
# when an event never comes, and it records how long each resume took without bounding it.
# Run after pnpm build:
#   pnpm --filter @rafters/mail-cloudflare test:kill
# Exit 0: it passed. Exit 1: it failed. Exit 2: fewer than two kills had rows left, so run it again.
import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
WRANGLER = os.path.join(HERE, "..", "..", "node_modules", ".bin", "wrangler")
FIXTURE = os.path.join(HERE, "fixture", "kill")
RUN = tempfile.mkdtemp(prefix="mail-kill-")
STATE = os.path.join(RUN, "state")
PORT, INSPECT = 8791, 9331
BASE = f"http://127.0.0.1:{PORT}"
BOX = "019cafbf-0000-7000-8000-000000000001"
N = 10000
# A hang guard, not a bound: a run that reaches it failed because an event never came.
# FR-MAIL-053-c12 proves the 30 s alarm; this run records how long a real resume took.
HANG_GUARD_S = 600
ENV = {
    **os.environ,
    "WRANGLER_SEND_METRICS": "false",
    "WRANGLER_LOG_PATH": RUN,
    "CLOUDFLARE_API_TOKEN": "",
    "CLOUDFLARE_ACCOUNT_ID": "",
}
child = None


class NeverCame(Exception):
    pass


def until(ready, what, step=0.05):
    """Waits for an event by asking until it is true. Gives the seconds it took, recorded and never compared."""
    began = time.monotonic()  # no-timing: hang guard
    while not ready():
        if time.monotonic() - began > HANG_GUARD_S:  # no-timing: hang guard
            raise NeverCame(what)
        time.sleep(step)  # no-timing: event wait
    return round(time.monotonic() - began, 2)  # no-timing: recorded, never asserted


def tree(pid):
    rows = [line.split() for line in subprocess.check_output(["ps", "-axo", "pid=,ppid="], text=True).splitlines()]
    found = []

    def walk(parent):
        for one, two in rows:
            if int(two) == parent:
                found.append(int(one))
                walk(int(one))

    walk(pid)
    return found


def answers():
    try:
        return urllib.request.urlopen(BASE + "/up", timeout=2).read() == b"up"
    except Exception:
        return False


def free(port):
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


def start():
    global child
    log = open(os.path.join(RUN, "wrangler.log"), "a")
    child = subprocess.Popen(
        [WRANGLER, "dev", "--port", str(PORT), "--inspector-port", str(INSPECT), "--persist-to", STATE, "--ip", "127.0.0.1"],
        cwd=FIXTURE, env=ENV, stdout=log, stderr=log, start_new_session=True,
    )
    until(answers, "wrangler to answer /up, see " + RUN)


def kill():
    global child
    if child is None:
        return
    for pid in [child.pid] + tree(child.pid):
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    child.wait()
    child = None
    until(lambda: free(PORT) and free(INSPECT), "the killed tree to let go of its ports")


def call(path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(f"{BASE}{path}", data=data, method="POST" if body is not None else "GET")
    return json.loads(urllib.request.urlopen(request, timeout=300).read())


def count(route):
    return call(f"/{route}?box={BOX}")["n"]


def main():
    subprocess.run(
        [WRANGLER, "d1", "migrations", "apply", "mail-kill-test", "--local", "--persist-to", STATE],
        cwd=FIXTURE, env=ENV, check=True, capture_output=True, input=b"y\n",
    )
    start()
    call(f"/mailbox?box={BOX}")
    for at in range(0, N, 1000):
        call(f"/seed?box={BOX}&from={at}&n=1000")
    call(f"/ping?box={BOX}")
    assert count("objects") == N
    call(f"/expunge?box={BOX}", list(range(1, N + 1)))
    kills = []
    for target in (7500, 4500, 1500):
        until(lambda: count("rows") <= target, f"rows to fall to {target}")
        kill()
        start()
        # Read after the restart, so a batch that committed during the kill cannot look like a resume.
        left = count("rows")
        took = None
        if left > 0:
            # Only D1 is read here: nothing calls the mailbox, so only its alarm can make the rows fall.
            took = until(lambda: count("rows") < left, f"rows to fall below {left} after kill {len(kills) + 1}")
        kills.append({"at_rows_left": left, "resumed_after_s": took})
    until(lambda: count("erased") == N, "every tombstone to be marked erased")
    result = {"kills": kills, "objects_left": count("objects"), "rows_left": count("rows"), "tombstones_erased": count("erased")}
    print(json.dumps(result))
    counted = [k for k in kills if k["at_rows_left"] > 0]
    if len(counted) < 2:
        return 2
    clean = result["objects_left"] == 0 and result["rows_left"] == 0 and result["tombstones_erased"] == N
    return 0 if clean else 1


code = 1
try:
    code = main()
except NeverCame as never:
    print(json.dumps({"never_came": str(never)}))
    code = 1
finally:
    try:
        kill()
    except NeverCame as never:
        print(json.dumps({"never_came": str(never)}))
        code = 1
sys.exit(code)
