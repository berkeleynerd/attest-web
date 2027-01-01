#!/usr/bin/env python3
"""Run the ordinary reader builds against explicitly selected local files."""
import argparse
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from live_driver import ROOT, browser_session
from offline_checks import altered_copy, check_cli, check_pages
from reader_checks import Reader


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fingerprint", required=True, help="independently confirmed signing fingerprint")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--public-key", type=Path, help="one exported public OpenPGP certificate")
    mode.add_argument("--browser-only", action="store_true", help="skip the independent CLI check")
    parser.add_argument("files", type=Path, nargs="+", help="two or more signed smol .html pages")
    args = parser.parse_args()
    fingerprint = "".join(args.fingerprint.split()).upper()
    if not re.fullmatch("[0-9A-F]{40}", fingerprint):
        parser.error("expected a full 40-hex-digit signing fingerprint")
    if len({p.resolve() for p in args.files}) < 2:
        parser.error("provide at least two different signed files")
    if not __debug__:
        parser.error("checks require Python assertions")

    with tempfile.TemporaryDirectory(prefix="attest-offline-") as temp:
        work = Path(temp).resolve()
        pages = []
        for index, path in enumerate(args.files):
            if (not path.is_file() or path.suffix.lower() != ".html" or
                    not 0 < path.stat().st_size <= 16 * 1024 * 1024 or
                    "\n" in path.name or "\r" in path.name):
                parser.error("expected nonempty .html files up to 16 MiB with single-line names")
            copy = work / str(index) / path.name
            copy.parent.mkdir()
            copy.write_bytes(path.read_bytes())
            pages.append(copy)
        altered = altered_copy(pages[0], work)
        ok = True
        if args.browser_only:
            print("Browser-only run. CLI verification skipped.")
        else:
            source = os.environ.get("ATTEST_SOURCE_DIR", ROOT.parent / "attest")
            tool = work / "attest"
            subprocess.run(["go", "build", "-o", tool, "."], cwd=source, check=True,
                           env=dict(os.environ, GOPROXY="off", GOTOOLCHAIN="local"))
            ok = check_cli(tool, args.public_key.read_bytes(), fingerprint, pages, altered)

        for browser, folder in (("firefox", "dist-firefox"), ("chrome", "dist")):
            profile = work / browser
            profile.mkdir()
            try:
                with browser_session(browser, ROOT / folder, profile, offline=True) as session:
                    ok &= check_pages(Reader(session), fingerprint, pages, altered)
            except (AssertionError, OSError, RuntimeError, KeyError) as exc:
                print(browser, "check failed", exc, file=sys.stderr)
                ok = False
        if not ok:
            raise SystemExit("Offline acceptance failed. Check signer and display results above.")
        print("Offline reader checks passed." if args.browser_only else "CLI and both offline readers passed.")


if __name__ == "__main__":
    main()
