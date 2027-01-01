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
from offline_checks import AcceptanceError, altered_copy, check_cli, check_pages, phase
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
    if not __debug__:
        parser.error("checks require Python assertions")

    with tempfile.TemporaryDirectory(prefix="attest-offline-") as temp:
        work = Path(temp).resolve()
        pages = []
        selected = set()
        for index, path in enumerate(args.files, 1):
            with phase(f"read page {index}"):
                selected.add(path.resolve(strict=True))
                if (not path.is_file() or path.suffix.lower() != ".html" or
                        not 0 < path.stat().st_size <= 16 * 1024 * 1024 or
                        "\n" in path.name or "\r" in path.name):
                    raise AcceptanceError("expected a nonempty .html file up to 16 MiB with a single-line name")
                copy = work / str(index) / path.name
                copy.parent.mkdir()
                copy.write_bytes(path.read_bytes())
                pages.append(copy)
        if len(selected) < 2:
            parser.error("provide at least two different signed files")
        with phase("prepare altered copy"):
            altered = altered_copy(pages[0], work)
        ok = True
        if args.browser_only:
            print("Browser-only run. CLI verification skipped.")
        else:
            source = os.environ.get("ATTEST_SOURCE_DIR", ROOT.parent / "attest")
            tool = work / "attest"
            with phase("read public certificate"):
                public_key = args.public_key.read_bytes()
            with phase("build attest offline (check Go, cached modules and ATTEST_SOURCE_DIR)"):
                subprocess.run(["go", "build", "-o", tool, "."], cwd=source, check=True, capture_output=True,
                               env=dict(os.environ, GOPROXY="off", GOTOOLCHAIN="local"))
            with phase("CLI verification"):
                ok = check_cli(tool, public_key, fingerprint, pages, altered)

        for browser, folder in (("firefox", "dist-firefox"), ("chrome", "dist")):
            profile = work / browser
            profile.mkdir()
            try:
                with phase("start reader and run checks"), browser_session(browser, ROOT / folder, profile, offline=True) as session:
                    ok &= check_pages(Reader(session), fingerprint, pages, altered)
            except AcceptanceError as exc:
                print(browser, "check failed", exc, file=sys.stderr)
                ok = False
        if not ok:
            raise SystemExit("Offline acceptance failed. Check signer and display results above.")
        print("Offline reader checks passed." if args.browser_only else "CLI and both offline readers passed.")


if __name__ == "__main__":
    try:
        with phase("offline acceptance"):
            main()
    except AcceptanceError as exc:
        raise SystemExit(str(exc)) from None
