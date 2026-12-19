# Runs Token Optimizer's real `setup-daemon --uninstall --this-install-only` (W1) with every way to start a program
# blocked: schtasks is faked and recorded, anything else raises. Used by token-optimizer-dashboard.test.mjs.
#   python fake-schtasks.py <scripts dir> <result.json> [real-home]
# Without "real-home" the plugin's own guard stays on: it refuses to touch the scheduler from a home that is not the
# account's (a test copy). With it, the guard is switched off so the removal itself can be seen.
import json
import os
import platform
import subprocess
import sys

scripts, out = sys.argv[1], sys.argv[2]
real_home = len(sys.argv) > 3 and sys.argv[3] == "real-home"
calls = []


def refuse(*args, **kwargs):
    raise RuntimeError("blocked: %r" % (args[:1],))


class Blocked(subprocess.Popen):
    def __init__(self, args, *rest, **kwargs):
        raise RuntimeError("blocked: %r" % (args,))


def fake_run(args, *rest, **kwargs):
    calls.append(list(args) if isinstance(args, (list, tuple)) else [str(args)])
    if not (isinstance(args, (list, tuple)) and args and args[0] == "schtasks"):
        raise RuntimeError("blocked: %r" % (args,))
    return subprocess.CompletedProcess(args=args, returncode=0, stdout="SUCCESS", stderr="")


subprocess.Popen = Blocked
subprocess.run = fake_run
subprocess.call = subprocess.check_call = subprocess.check_output = subprocess.getoutput = refuse
os.system = refuse
for name in ("startfile", "spawnv", "spawnve", "spawnl", "spawnle", "spawnvp", "spawnlp", "execv", "execve",
             "execvp", "posix_spawn", "posix_spawnp", "fork", "popen"):
    if hasattr(os, name):
        setattr(os, name, refuse)
try:
    import _winapi
    _winapi.CreateProcess = refuse
except ImportError:
    pass
platform.system = lambda: "Windows"

sys.path.insert(0, scripts)
import measure  # noqa: E402

if real_home:
    measure._HOME_REDIRECTED = False
    measure._SNAPSHOT_DIR_OVERRIDE = ""
try:
    code = measure._setup_daemon_cli(["--uninstall", "--this-install-only"])
except SystemExit as exit_:
    code = exit_.code
with open(out, "w", encoding="utf-8") as f:
    json.dump({"code": code, "calls": calls}, f)
