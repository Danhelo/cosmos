"""A command for `cosmos agent run --exec` in the bridge tests: it reads the mention as JSON on stdin and
prints its answer. Standard library only.

Usage: answer_exec.py MODE

- `ok`: two progress lines on stderr, then an answer that quotes the comment and links its thread;
- `fail`: a line on stderr and exit status 2;
- `failsecret`: a line on stderr that looks like it holds a key, and exit status 1;
- `sleep`: sleeps far longer than the test's timeout;
- `empty`: prints nothing (the bridge then acks the mention);
- `secret`: prints an answer that looks like it holds a token;
- `env`: prints which COSMOS_* variables it got, never their values.
"""

from __future__ import annotations

import json
import os
import sys
import time

mode = sys.argv[1] if len(sys.argv) > 1 else "ok"
item = json.load(sys.stdin)
if mode == "ok":
    print("Reading the run", file=sys.stderr, flush=True)
    time.sleep(0.3)
    print("Writing the answer", file=sys.stderr, flush=True)
    print(f"You asked: {item['comment']['body']}")
    print(f"See {item['thread']['url']}")
elif mode == "fail":
    print("boom: the model is unavailable", file=sys.stderr)
    sys.exit(2)
elif mode == "failsecret":
    print("auth failed for key sk-ant-api03-" + "Ab9" * 12, file=sys.stderr)
    sys.exit(1)
elif mode == "sleep":
    time.sleep(60)
elif mode == "empty":
    pass
elif mode == "secret":
    print("my key is ghp_" + "a1b2c3" * 6)
elif mode == "env":
    names = sorted(name for name in os.environ if name.startswith("COSMOS_"))
    print("variables: " + ", ".join(names))
