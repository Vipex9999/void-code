"""Scores made-up threads with Token Optimizer's own code, for token-quality.test.mjs.

    python -I token-quality.py <the plugin's scripts folder> <a throwaway folder>

HOME and CLAUDE_CONFIG_DIR must already point at throwaway folders: measure.py reads them as it loads. Prints one JSON
object, name -> what the bar reads. Runs against older copies of the plugin too, to compare them.
"""
import json
import os
import sys
from datetime import datetime, timedelta, timezone

scripts, out = sys.argv[1:3]
sys.dont_write_bytecode = True
sys.path.insert(0, scripts)
import measure  # noqa: E402

if os.path.commonpath([os.path.realpath(measure.CLAUDE_DIR), os.path.realpath(os.path.dirname(out))]) != os.path.realpath(os.path.dirname(out)):
    sys.exit(f"not a throwaway folder: {measure.CLAUDE_DIR}")

START = datetime(2026, 12, 1, 8, 0, tzinfo=timezone.utc)


class Thread:
    def __init__(self, model="claude-opus-5-6"):
        self.rows, self.model, self.n = [], model, 0

    def add(self, **row):
        self.n += 1
        stamp = (START + timedelta(seconds=20 * self.n)).isoformat().replace("+00:00", "Z")
        self.rows.append({"uuid": f"row-{self.n}", "timestamp": stamp, "cwd": "/work", **row})

    def call(self, name, given, tokens, error=False, size=200):
        ident = f"call-{self.n}"
        usage = {"input_tokens": 10, "cache_read_input_tokens": tokens - 10, "cache_creation_input_tokens": 0, "output_tokens": 50}
        self.add(type="assistant", message={"role": "assistant", "id": f"m-{self.n}", "model": self.model, "usage": usage,
                                            "stop_reason": "tool_use", "content": [{"type": "tool_use", "id": ident, "name": name, "input": given}]})
        self.add(type="user", message={"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": ident, "is_error": error, "content": "x" * size}]})

    def work(self, calls, tokens):
        """Ordinary work: every command is another one, and all of them succeed."""
        for _ in range(calls):
            self.call("Bash", {"command": f"step {self.n}"}, tokens)
        return self

    def stuck(self, calls, tokens):
        """The same command fails again and again."""
        for _ in range(calls):
            self.call("Bash", {"command": "build it"}, tokens, error=True)
        return self

    def failing(self, calls, tokens):
        """Every second command fails, each time another one."""
        for i in range(calls):
            self.call("Bash", {"command": f"try {self.n}"}, tokens, error=i % 2 == 0)
        return self

    def rereading(self, times, tokens):
        """Files changed once and then read in full again and again."""
        for i in range(times):
            path = f"/work/file-{i % 5}.txt"
            if i < 5:
                self.call("Edit", {"file_path": path}, tokens)
            self.call("Read", {"file_path": path}, tokens)
        return self

    def compact(self, before=367_000, after=30_000):
        self.add(type="system", subtype="compact_boundary", compactMetadata={"trigger": "auto", "preTokens": before, "postTokens": after})
        return self

    def score(self, name):
        path = os.path.join(out, name + ".jsonl")
        with open(path, "w", encoding="utf-8") as stream:
            stream.writelines(json.dumps(row) + "\n" for row in self.rows)
        return shown(measure.compute_quality_score(measure._parse_jsonl_for_quality(path)))


def shown(q):
    keys = ("resource_health", "score", "resource_health_grade", "base_score", "continuity", "compactions", "score_version", "measured", "top_drag", "signals")
    return {key: q.get(key) for key in keys}


def counted(tokens, window, model, compactions=0):
    """What Codex, Cursor and the others hand over: a size and a count, no tool calls around a compaction."""
    from _measure.quality_continuity import session_quality
    return shown(session_quality(context_tokens=tokens, context_window=window, model=model, compactions=compactions))


def healthy(compactions, tokens):
    thread = Thread().work(25, 200_000)
    for _ in range(compactions):
        thread.compact().work(25, 200_000)
    return thread.work(5, tokens)


threads = {
    "fresh": Thread().work(12, 40_000),
    "310k": healthy(0, 310_000),
    "365k": healthy(0, 365_000),
    "1-compaction": healthy(1, 180_000),
    "15-compactions": healthy(15, 180_000),
    "45-compactions": healthy(45, 180_000),
    "15-compactions-350k": healthy(15, 350_000),
    "just-compacted": healthy(3, 180_000).compact(),
    "stuck-after": healthy(2, 200_000).compact().stuck(20, 60_000),
    "failing-after": healthy(2, 200_000).compact().failing(20, 60_000),
    "stuck-then-40-good": healthy(2, 200_000).compact().stuck(20, 60_000).work(40, 90_000),
    "stuck-then-120-good": healthy(2, 200_000).compact().stuck(20, 60_000).work(120, 150_000),
    "stuck-then-compacted-well": healthy(2, 200_000).compact().stuck(20, 60_000).work(20, 300_000).compact().work(25, 60_000),
    "stuck-twice": healthy(2, 200_000).compact().stuck(25, 60_000).compact().stuck(20, 60_000),
    "550k": healthy(0, 550_000),
    "680k": healthy(0, 680_000),
    "800k": healthy(0, 800_000),
    "950k": healthy(0, 950_000),
    "rereading-350k": Thread().rereading(60, 350_000),
    "rereading-560k": Thread().rereading(60, 560_000),
    "200k-window-60k": Thread("claude-opus-4-5").work(25, 60_000),
    "200k-window-120k": Thread("claude-opus-4-5").work(25, 120_000),
    "200k-window-170k": Thread("claude-opus-4-5").work(25, 170_000),
}
result = {name: thread.score(name) for name, thread in threads.items()}
for model, window in (("gpt-5.5", 258_400), ("gpt-5.4", 258_400), ("gemini-3-pro", 1_048_576), ("something-else", 1_000_000)):
    for share in (0.1, 0.3, 0.6, 0.9):
        result[f"{model}@{share}"] = counted(int(window * share), window, model)
    result[f"{model}@0.3x4"] = counted(int(window * 0.3), window, model, 4)
print(json.dumps(result))
