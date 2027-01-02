"""Live navigation and reading-list checks. Only the test copy gets disposable keys."""
import collections
from contextlib import ExitStack
import gzip
import http.server
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time

from chrome_navigation import check_chrome
from design_checks import check_icons, check_large_text
from live_driver import LONG_PAGE_PATH, ROOT, browser_session, check_popup
from offline_checks import AcceptanceError, altered_copy, check_cli, check_pages, phase
from reader_checks import Reader


def check_firefox(api, prefix, page_handle, probe_handle, origin, counts, mode,
                  header_cases, content_types, altered, observations, fingerprint, other_fingerprint):
    def query(url=None):
        api("POST", prefix + "/window", {"handle": probe_handle})
        script = """
            const [url, origin, done] = arguments;
            (async () => {
                // Read completion events before sampling the resulting page and badge.
                const trace = await browser.runtime.sendMessage({type: "test-events"});
                const tabs = await browser.tabs.query({});
                const tab = tabs.find(t => url ? t.url === url : t.url.startsWith(origin));
                if (!tab) return null;
                const tabId = tab.id;
                const page = await browser.runtime.sendMessage({type: "get-verification", tabId, url: tab.url});
                const badge = await browser.browserAction.getBadgeText({tabId});
                const color = await browser.browserAction.getBadgeBackgroundColor({tabId});
                const title = await browser.browserAction.getTitle({tabId});
                return {page, badge, title, color, trace};
            })().then(done, e => done({error: String(e)}));
        """
        return api("POST", prefix + "/execute/async", {"script": script, "args": [url, origin]})

    def final_result(path, expected, green=True, *, download=False):
        badge, color, title = {
            "AUTHENTIC": (("✓", [76, 175, 80], "Page verified · Expected signer") if green
                          else ("i", [255, 235, 59], "Signed body · Display unconfirmed")),
            "INVALID": ("!", [244, 67, 54], "Page · different signer" if path == "/other-key"
                        else "Page · signature check failed"),
            "UNKNOWN": ("", [158, 158, 158], "Page unverified · Open offline reader"),
        }[expected]
        source = "unavailable" if download else "exact-response"
        for _ in range(120):
            result = query(origin + path)
            if result and "page" in result:
                page = result["page"]
                ready = (not page.get("pending") and page["byteSource"] == source
                         and page["result"]["verdict"] == expected and result["badge"] == badge
                         and result["color"][:3] == color and result["title"] == "Attested Web · " + title)
                if ready and download:
                    events = result["trace"]
                    url = origin + "/attachment"
                    ready = (any(e["name"] == "onCompleted" and e["details"]["url"] == url for e in events)
                             and any(e["name"] == "complete" and e["args"][1]["url"] == url for e in events))
                if ready:
                    if expected == "AUTHENTIC":
                        assert page["result"]["signerFingerprint"] == fingerprint, page
                        assert page["responsePolicy"]["allowed"] is green, page
                    observations.append({"path": "/attachment" if download else path,
                                         "page": page, "badge": badge, "color": result["color"]})
                    print(observations[-1]["path"].split("?")[0], expected, source, badge, color, flush=True)
                    return result
            time.sleep(0.05)
        raise AssertionError((path, expected, source, badge, color, result))

    def check(path, expected="UNKNOWN", green=True):
        api("POST", prefix + "/window", {"handle": page_handle})
        api("POST", prefix + "/url", {"url": origin + path})
        return final_result(path, expected, green)

    for path in ["/signed", "/gzip", "/xml"]: check(path, "AUTHENTIC")
    check(LONG_PAGE_PATH, "AUTHENTIC")
    check_popup(api, prefix, origin + LONG_PAGE_PATH, "Page signature verified", "exact-response", fingerprint)
    for path in [*header_cases, *content_types]:
        check(path, "AUTHENTIC", green=False)
        if path in ["/header-link", "/header-csp-permissive", "/header-csp-restrictive"]:
            api("POST", prefix + "/window", {"handle": page_handle})
            display = api("POST", prefix + "/execute/sync", {"script": "const p=document.querySelector('p');return {before:getComputedStyle(p,'::before').content,after:getComputedStyle(p,'::after').content,color:getComputedStyle(p).color,text:p.textContent};", "args": []})
            if path == "/header-link":
                assert "UNSIGNED HEADER TEXT" in display["after"] and counts["/unsigned.css"] > 0, display
                assert display["color"] == "rgb(201, 17, 88)", display
            if path == "/header-csp-permissive": assert "A & B < C" in display["before"], display
            if path == "/header-csp-restrictive": assert display["before"] == "none", display
            observations[-1]["display"] = display
    # Refresh cannot qualify for green before navigation, and the
    # unsigned destination cannot inherit the body's valid signature.
    check("/header-refresh", "AUTHENTIC", green=False)
    final_result("/plain", "UNKNOWN")
    check("/alternate", "INVALID")
    assert counts["/alternate"] == 1, "Firefox verified a second response instead of delivered bytes"
    check("/appended")
    check("/plain")
    check_popup(api, prefix, origin + "/plain", "Page unverified", "exact-response")
    check("/other-key", "INVALID")
    check_popup(api, prefix, origin + "/other-key", "Different signer", "exact-response",
                other_fingerprint, expected_key=fingerprint)
    check("/reload", "AUTHENTIC")
    check_popup(api, prefix, origin + "/reload", "Page signature verified", "exact-response", fingerprint)
    mode["headers"] = [("Link", '</unsigned.css>; rel="stylesheet"')]
    check("/reload", "AUTHENTIC", green=False)
    check_popup(api, prefix, origin + "/reload", "Display unconfirmed", "exact-response", fingerprint)
    mode["headers"] = []
    check("/reload", "AUTHENTIC")
    mode["reload"] = altered
    check("/reload", "INVALID")
    check_popup(api, prefix, origin + "/reload", "Signature check failed", "exact-response")
    # A server redirect must verify the final delivered document.
    for path, target, green in [("/redirect", "/signed", True), ("/redirect-unsupported", "/signed", True), ("/redirect-to-unsupported", "/header-link", False)]:
        api("POST", prefix + "/window", {"handle": page_handle})
        api("POST", prefix + "/url", {"url": origin + path})
        final_result(target, "AUTHENTIC", green)
    check("/signed", "AUTHENTIC")
    check("/plain")
    before = counts["/signed"]
    api("POST", prefix + "/window", {"handle": page_handle})
    api("POST", prefix + "/back", {})
    for _ in range(100):
        result = query(origin + "/signed")
        if result and (counts["/signed"] == before or result.get("page", {}).get("byteSource") == "exact-response"): break
        time.sleep(0.05)
    assert result and "page" in result, result
    if counts["/signed"] == before:
        assert result["page"]["result"]["verdict"] != "AUTHENTIC" and result["badge"] != "✓", result
    else:
        assert result["page"]["result"]["verdict"] == "AUTHENTIC", result
    print("/history", result["page"]["result"]["verdict"], result["page"]["byteSource"], flush=True)
    api("POST", prefix + "/window", {"handle": page_handle})
    api("POST", prefix + "/execute/sync", {"script": "setTimeout(() => location.href = arguments[0], 0);", "args": [origin + "/attachment"]})
    try:
        assert mode["waiting"].wait(5), "download request did not start"
        # A request alone is not evidence of completion. Hold the response
        # until the test has observed that the check is still outstanding.
        waiting = query()
        assert waiting and not any(e["name"] == "onCompleted" and e["details"]["url"] == origin + "/attachment"
                                   for e in waiting["trace"]), waiting
    finally:
        mode["release"].set()
    final_result("/signed", "UNKNOWN", download=True)


def check_reader_layout(reader, fingerprint, article):
    def resize(width, height):
        # WebDriver sizes the outer window. Account for browser chrome on each platform.
        for _ in range(4):
            w, h = reader.evaluate("return [innerWidth, innerHeight]")
            if abs(width - w) <= 2 and abs(height - h) <= 2:
                return
            rect = reader.call("GET", "/window/rect")
            reader.call("POST", "/window/rect", {"width": rect["width"] + width - w,
                                                  "height": rect["height"] + height - h})
            time.sleep(0.1)
        raise AssertionError(("reader viewport", width, height, reader.evaluate("return [innerWidth, innerHeight]")))

    def check_article(expanded):
        # A visible iframe edge is insufficient. Measure the actual first line of text.
        def check_heading(_text):
            assert reader.evaluate("""
                const range = document.createRange();
                range.selectNodeContents(document.querySelector("h1"));
                const line = range.getBoundingClientRect();
                return line.height > 0 && line.top >= 0 && line.bottom <= innerHeight;
            """), "Article heading outside the reading frame"

        reader.check("verified", fingerprint, article, sample_title="Article 2", inspect_preview=check_heading)
        assert reader.evaluate("""
            const frame = document.querySelector("#document").getBoundingClientRect();
            return frame.top >= 0 && frame.bottom <= innerHeight + 1 && frame.height >= innerHeight / 2
                && document.documentElement.scrollWidth <= innerWidth && !document.querySelector("#evidence").open;
        """), "The article should fit in the window with key details collapsed"
        assert reader.evaluate("""
            return [document.querySelector("#toggle").getAttribute("aria-expanded") === "true",
                    !!document.querySelector("#shelf").getClientRects().length];
        """) == [expanded, expanded]

    def check_keyboard():
        tab, shift, page_down = "\ue004", "\ue008", "\ue00f"

        def press(*keys):
            actions = [{"type": "keyDown", "value": key} for key in keys]
            actions.extend({"type": "keyUp", "value": key} for key in reversed(keys))
            reader.call("POST", "/actions", {"actions": [{"type": "key", "id": "keys", "actions": actions}]})

        def article_scroll():
            reader.call("POST", "/frame", {"id": reader.evaluate("return document.querySelector('#document')")})
            try:
                return reader.evaluate("return window.scrollY")
            finally:
                reader.call("POST", "/frame/parent", {})

        reader.evaluate("document.querySelector('#file').focus()")
        press(tab)
        assert reader.evaluate("return document.activeElement.id") == "document", "Tab should enter the article"
        before = article_scroll()
        press(page_down)
        for _ in range(60):
            if article_scroll() > before:
                break
            time.sleep(0.05)
        else:
            raise AssertionError("Page Down did not scroll the article")
        press(shift, tab)
        assert reader.evaluate("return document.activeElement.id") == "file", "Shift+Tab should return to the picker"
        if reader.evaluate("return document.querySelector('#shelf').hidden"):
            press(shift, tab)
            # After leaving the sandboxed frame, Firefox on Linux can deliver
            # key events to an unfocused tab without activating native buttons.
            reader.call("POST", "/window", {"handle": reader.handle})
            reader.evaluate("window.focus()")
            active = reader.evaluate("return document.activeElement.id")
            assert active == "toggle", ("Expected Files button", active)
            press(" ")  # Activate the native Files button with Space.
            for _ in range(40):
                if reader.evaluate("return document.activeElement.getAttribute('aria-current')") == "true":
                    break
                time.sleep(0.05)
            else:
                raise AssertionError(("Expected current file", reader.evaluate(
                    "return [document.activeElement.id, document.activeElement.className, document.querySelector('#shelf').hidden]")))
            press("\ue00c")  # Escape
            assert reader.evaluate("return document.querySelector('#shelf').hidden && document.activeElement.id === 'toggle'")

    resize(1280, 800)
    reader.choose(article)
    check_article(False)
    reader.click("#evidence summary")
    assert reader.evaluate("""
        return ["expected", "signer"].filter(id => document.getElementById(id).getClientRects().length).length;
    """) == 1, "Show a matching key only once"
    reader.click("#evidence summary")
    reader.click("#clear")
    batch = [article] * 10
    reader.choose(*batch)
    reader.check_list(batch)
    check_article(True)
    check_keyboard()
    reader.click("#list button.open", 0)  # Reopen at the top before checking the narrow layout.
    resize(520, 690)
    check_article(False)
    reader.click("#list button.open", 9)
    check_article(False)
    check_keyboard()
    reader.click("#toggle")
    assert reader.evaluate("""
        const list = document.querySelector("#list");
        const row = list.querySelector('li:last-child button.open[aria-current="true"]');
        const bounds = list.getBoundingClientRect();
        const rect = row?.getBoundingClientRect();
        return rect?.height > 0 && rect.top >= bounds.top - 1 && rect.bottom <= Math.min(bounds.bottom, innerHeight) + 1;
    """), "Reopening the list should reveal the selected duplicate"
    check_large_text(reader, fingerprint, article)
    reader.click("#clear")
    reader.check("idle", fingerprint)


def run_smoke(browser):
    # Check the built artifact before creating the disposable test copy.
    dist = ROOT / ("dist-firefox" if browser == "firefox" else "dist")
    manifest = json.loads((dist / "manifest.json").read_text(encoding="utf-8"))
    action = manifest["browser_action" if browser == "firefox" else "action"]
    assert action["default_title"].startswith("Attested Web")
    assert {"16", "32"} <= action["default_icon"].keys()
    assert action["default_icon"].items() <= manifest["icons"].items()
    assert {"48", "128"} <= manifest["icons"].keys()
    for size, asset in manifest["icons"].items():
        png = (dist / asset).read_bytes()
        assert png.startswith(bytes.fromhex("89504e470d0a1a0a0000000d49484452"))
        assert png[16:24] == int(size).to_bytes(4, "big") * 2
    if browser == "firefox":
        assert manifest["browser_specific_settings"]["gecko"]["strict_min_version"] == "129.0"
        assert "minimum_chrome_version" not in manifest
    else:
        assert manifest["minimum_chrome_version"] == "137.0.7151.119"
        assert "browser_specific_settings" not in manifest

    source = os.environ.get("ATTEST_SOURCE_DIR")
    if not source:
        source = next(str(path) for path in [ROOT.parent / "attest", ROOT.parent / "web-ring/attest"] if (path / "gpg.go").exists())
    with tempfile.TemporaryDirectory(prefix="attest-smoke-") as temp, ExitStack() as cleanup:
        work = Path(temp)
        home = work / "gpg"
        home.mkdir(mode=0o700)
        env = dict(os.environ, GNUPGHOME=str(home))
        cleanup.callback(subprocess.run, ["gpgconf", "--kill", "all"], env=env, check=False, capture_output=True)

        def run(label, args, **kwargs):
            with phase(label):
                return subprocess.check_output([str(arg) for arg in args], env=env, stderr=subprocess.PIPE, **kwargs)

        def make_signer(email):
            run("Creating a disposable GPG key", [
                "gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", "",
                "--quick-generate-key", f"Browser Test <{email}>", "ed25519", "sign", "1d"])
            records = run("Reading the test public key", [
                "gpg", "--batch", "--with-colons", "--with-key-data", "--list-keys", f"<{email}>"])
            fields = [line.split(":") for line in records.decode(errors="replace").splitlines()]
            key = next((row[9] for row in fields if row[0] == "fpr" and len(row) > 9), "")
            point = next((row[3] for row in fields if row[:2] == ["pkd", "1"] and len(row) > 3), "")
            if not re.fullmatch("[0-9A-F]{40}", key) or not re.fullmatch("40[0-9A-Fa-f]{64}", point):
                raise AcceptanceError("Could not read the disposable signing key")
            return key, point[2:]

        tool = work / "attest"
        run("Building attest", ["go", "build", "-o", tool, "."], cwd=source)
        fingerprint, point = make_signer("browser@example.invalid")
        other_fingerprint, other_point = make_signer("other@example.invalid")
        known_keys = {fingerprint: point, other_fingerprint: other_point}
        payload = '<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><meta charset="utf-8" /><title>Browser Test</title><style>/*<![CDATA[*/p::before{content:"A & B < C"}/*]]>*/</style></head><body><p>Signed page Café 日本語</p></body></html>\n'.encode()
        input_file, signed_file = work / "input.html", work / "signed.html"
        input_file.write_bytes(payload)
        run("Signing the navigation page", [tool, "sign", "-k", fingerprint, "-o", signed_file, input_file])
        signed = signed_file.read_bytes()
        altered = signed.replace(b"Signed page", b"Forged page", 1)
        unexpected = work / "unexpected.html"
        run("Signing with the second test key", [tool, "sign", "-k", other_fingerprint, "-o", unexpected, input_file])
        other_signed = unexpected.read_bytes()

        extension = work / "extension"
        shutil.copytree(dist, extension)
        sources = work / "src"
        shutil.copytree(ROOT / "src", sources)
        if browser == "firefox":
            background = sources / "extension/background.ts"
            background_text = background.read_text()
            trace = """
    const testEvents: unknown[] = [];
    for (const name of ['navigate','capture','commit','end','complete','navigationError','unavailable','remove']) {
     const original = delivered[name].bind(delivered);
     delivered[name] = (...args) => { testEvents.push({name,args}); return original(...args); };
    }
    chrome.runtime.onMessage.addListener((message,_sender,respond) => { if(message?.type==='test-events') respond(testEvents); });
    for (const [name, extra] of [['onBeforeRequest', []], ['onHeadersReceived', ['responseHeaders']], ['onCompleted', []], ['onErrorOccurred', []]]) {
     const args = [details => testEvents.push({name, details}), {urls:['http://*/*','https://*/*'], types:['main_frame']}];
     if (name !== 'onErrorOccurred') args.push(extra);
     browser.webRequest[name].addListener(...args);
    }
    """
            background.write_text(background_text.replace('const delivered = new DeliveredPages(results, badge);', 'const delivered = new DeliveredPages(results, badge);' + trace))
        (sources / "verify-core/trust.ts").write_text(
            f'export const EXPECTED_FINGERPRINT = "{fingerprint}";\n'
            f'export const TRUSTED_KEYS: Record<string,string> = {json.dumps(known_keys)};\n'
        )
        build = """
const [modules, entry, outfile] = process.argv.slice(1);
require(modules + "/esbuild").buildSync({entryPoints: [entry], outfile, nodePaths: [modules],
                                        bundle: true, format: "iife", target: "es2022"});
"""
        for entry in ("background", "popup/popup", "viewer/viewer"):
            run("Building the test extension", [
                "node", "-e", build, ROOT / "node_modules",
                sources / f"extension/{entry}.ts", extension / f"{entry}.js"])

        counts = collections.Counter()
        mode = {"reload": signed, "headers": [], "waiting": threading.Event(), "release": threading.Event()}
        observations = []
        header_cases = {
            "/header-link": [("Link", '</unsigned.css>; rel="stylesheet"')],
            "/header-refresh": [("Refresh", "3; url=/plain")],
            "/header-csp-permissive": [("Content-Security-Policy", "default-src * 'unsafe-inline'")],
            "/header-csp-restrictive": [("Content-Security-Policy", "default-src 'none'; style-src 'none'")],
            "/header-csp-report": [("Content-Security-Policy-Report-Only", "default-src 'none'; report-uri /report")],
            "/header-language": [("Content-Language", "fr")],
            "/header-inline": [("Content-Disposition", "inline")],
        }
        content_types = {
            "/header-plain": "text/plain; charset=utf-8",
            "/header-utf16": "text/html; charset=utf-16le",
            "/header-no-charset": "text/html",
            "/header-no-type": None,
        }

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                counts[self.path] += 1
                if ((self.path == "/delayed" and counts[self.path] == 2)
                        or (browser == "firefox" and self.path == "/attachment")):
                    mode["waiting"].set()
                    if not mode["release"].wait(15):
                        self.send_error(504)
                        return
                if self.path == "/release-delayed":
                    mode["release"].set()
                    self.send_response(204)
                    self.end_headers()
                    return
                if self.path in ["/redirect", "/redirect-unsupported", "/redirect-to-unsupported"]:
                    self.send_response(302)
                    self.send_header("Location", "/header-link" if self.path == "/redirect-to-unsupported" else "/signed")
                    if self.path == "/redirect-unsupported":
                        self.send_header("Link", '</unsigned.css>; rel="stylesheet"')
                        self.send_header("Content-Security-Policy", "default-src 'none'")
                    self.end_headers()
                    return
                if self.path == "/unsigned.css":
                    body = b'p::after{content:"UNSIGNED HEADER TEXT"} p{color:rgb(201,17,88)}'
                    self.send_response(200)
                    self.send_header("Content-Type", "text/css; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                body = altered if self.path == "/alternate" and counts[self.path] == 1 else signed
                if self.path == "/other-key": body = other_signed
                if self.path == "/reload": body = mode["reload"]
                if self.path == "/plain": body = payload
                if self.path == "/appended": body = signed + b"<p>Unsigned content</p>"
                if self.path == "/gzip": body = gzip.compress(body)
                self.send_response(200)
                content_type = content_types.get(self.path, "application/xhtml+xml; charset=utf-8" if self.path == "/xml" else "text/html; charset=utf-8")
                if content_type: self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                if self.path == "/gzip": self.send_header("Content-Encoding", "gzip")
                if self.path == "/attachment": self.send_header("Content-Disposition", 'attachment; filename="signed.html"')
                for name, value in header_cases.get(self.path, mode["headers"] if self.path == "/reload" else []):
                    self.send_header(name, value)
                self.end_headers()
                try:
                    for offset in range(0, len(body), 37):
                        self.wfile.write(body[offset:offset + 37])
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    pass

            def log_message(self, *args): pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"

        try:
            with browser_session(browser, extension, work) as session:
                check_icons(*session[:2], manifest["icons"])
                check_popup(*session[:2], None, "Page unverified", "unavailable")
                navigation = check_firefox if browser == "firefox" else check_chrome
                navigation(*session[:4], origin, counts, mode, header_cases, content_types,
                           altered, observations, fingerprint, other_fingerprint)
                reader = Reader(session)

                def check_reader(state, path=None, title=None):
                    reader.check(state, fingerprint, path, sample_title=title, fixture=True)

                def sign_local(name, body, key=fingerprint):
                    path = work / name
                    input_file.write_text(f'<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>{body}</body></html>', encoding="utf-8")
                    run("Signing a reader page", [tool, "sign", "-k", key, "-o", path, input_file])
                    return path

                paragraph = "<p>Signed page Café 日本語</p>"
                local = signed_file
                renamed = work / "local.attest.html"
                shutil.copyfile(local, renamed)
                invalid = work / "invalid.html"
                invalid.write_bytes(local.read_bytes().replace(b"Signed page", b"Forged page", 1))
                blocked = sign_local("blocked.html", paragraph + f'<img src="{origin}/reader-image">')
                trailing = work / "trailing.html"
                trailing.write_bytes(signed + b"\n")
                # The disposable reader has no public key for the signed repository fixture.
                missing_key = ROOT / "test/fixtures/index.html"
                unreadable = "No readable signature"
                # Picking one more file appends it and opens the new selection.
                selections = [
                    (local, "verified", None),
                    (invalid, "failed", "Signature check failed"),
                    (renamed, "verified", None),
                    (blocked, "blocked", "Display blocked"),
                    (input_file, "failed", unreadable),
                    (trailing, "failed", unreadable),
                    (missing_key, "failed", "Public key unavailable"),
                ]
                for path, state, heading in selections:
                    reader.choose(path)
                    check_reader(state, path)
                    if heading:
                        assert reader.evaluate("return document.querySelector('#title').textContent;") == heading, path.name
                        assert reader.evaluate("""
                            return !document.querySelector('#withheld').hidden &&
                                document.querySelector('#message').textContent.includes("publisher");
                        """), "A withheld document needs a recovery step"
                reader.check_list([path for path, _, _ in selections])
                reader.click("#list button.open", 0)
                check_reader("verified", local)
                # Simulate missing WebCrypto in this disposable reader tab only.
                # Reopening the same file must clear its previous preview and signer.
                reader.evaluate("Object.defineProperty(window, 'crypto', {value: undefined, configurable: true});")
                reader.click("#list button.open", 0)
                check_reader("failed", local)
                assert "WebCrypto" in reader.evaluate("return document.querySelector('#message').textContent;")
                reader.reload()
                check_reader("idle")

                # A single multi-file choice opens its first entry in selection order.
                batch = [local, invalid, blocked, renamed]
                reader.choose(*batch)
                check_reader("verified", local)
                reader.check_list(batch)
                # A second reader tab must start empty and leave this tab alone.
                reader.check_second_tab(fingerprint)
                reader.check_list(batch)
                check_reader("verified", local)
                for index, state in enumerate(["failed", "blocked", "verified"], start=1):
                    reader.click("#list button.open", index)
                    check_reader(state, batch[index])
                reader.click("#list button.remove", 3)
                check_reader("blocked", blocked)
                reader.click("#list button.open", 0)
                check_reader("verified", local)
                reader.click("#list button.remove", 0)
                check_reader("failed", invalid)
                reader.check_list([invalid, blocked])
                reader.click("#clear")
                check_reader("idle")

                illustrated = sign_local("contents.html", """
                    <svg role="img" viewBox="0 0 20 20"><title>Triangle</title>
                      <path d="m 2,2 16,0 -8,16 z" style="fill:#c00"/></svg>
                    <details><summary><span>Show contents</span><span>Hide contents</span> · 2 sections</summary>
                      <ol><li><a href="#intro">Introduction</a></li><li>Conclusion</li></ol></details>
                """)

                def check_contents(text):
                    assert "Contents · 2 sections" in text and "Introduction" in text and "Conclusion" in text
                    assert reader.evaluate("""
                        const shape = document.querySelector('svg[role="img"] path');
                        return shape?.getBoundingClientRect().width > 0 &&
                            getComputedStyle(shape).fill === 'rgb(204, 0, 0)' &&
                            document.querySelector('svg title')?.textContent === 'Triangle';
                    """)

                reader.choose(illustrated)
                reader.check("verified", fingerprint, illustrated, inspect_preview=check_contents)
                reader.click("#clear")
                check_reader("idle")

                numbered = sign_local("numbered.html", """
                    <ol type="a" start="2"><li>Second</li><li value="5">Fifth</li></ol>
                    <ol type="I" start="4" reversed="reversed"><li>Fourth</li><li value="2">Second</li></ol>
                """)

                def check_numbering(_text):
                    numbering = reader.evaluate("""
                        return Array.from(document.querySelectorAll("ol"), list => [
                            getComputedStyle(list.firstElementChild).listStyleType,
                            list.start, list.reversed, list.lastElementChild.value
                        ]);
                    """)
                    assert numbering == [["lower-alpha", 2, False, 5], ["upper-roman", 4, True, 2]], numbering

                reader.choose(numbered)
                reader.check("verified", fingerprint, numbered, inspect_preview=check_numbering)
                reader.click("#clear")
                check_reader("idle")

                markup = "".join(
                    "<pre>" + "\n" * count + content + "</pre>"
                    for count in range(4) for content in ("plain", "<code>\nnested</code>")
                )
                preformatted = sign_local("preformatted.html", markup)

                def check_preformatted(_text):
                    expected, actual = reader.evaluate(f"""
                        const source = new DOMParser().parseFromString({json.dumps(markup)}, "text/html");
                        const blocks = doc => Array.from(doc.querySelectorAll("pre"), pre => pre.textContent);
                        return [blocks(source), blocks(document)];
                    """)
                    assert actual == expected, (expected, actual)

                reader.choose(preformatted)
                reader.check("verified", fingerprint, preformatted, inspect_preview=check_preformatted)

                # A valid signature from another known key must clear the previous preview.
                reader.choose(unexpected)
                try:
                    reader.check(None, fingerprint, unexpected)
                except AcceptanceError as exc:
                    diagnostic = str(exc)
                else:
                    raise AssertionError("Reader accepted an unexpected signer")
                assert "valid signature from an unexpected signer" in diagnostic, "Wrong signer diagnostic"
                assert all(key not in "".join(diagnostic.split()).upper() for key in known_keys), "Diagnostic exposed signer"
                assert "Signed page" not in diagnostic, "Diagnostic exposed page content"
                assert reader.evaluate("return document.querySelector('#status').dataset.state;") == "failed"
                assert reader.evaluate("""
                    const evidence = document.querySelector("#evidence");
                    const live = document.querySelector('[role="status"]');
                    return evidence.open && !live.contains(evidence) && live.innerText.includes("Different signer")
                        && live.innerText.includes("Confirm the key independently")
                        && ["expected", "signer"].every(id => document.getElementById(id).getClientRects().length);
                """), "Show both keys outside the brief status announcement"
                signer = reader.evaluate("return document.querySelector('#signer').textContent;")
                assert "".join(signer.split()).upper() == other_fingerprint, "Incorrect signer shown"
                assert not reader.evaluate("return !!document.querySelector('iframe');"), "Unexpected preview"
                reader.click("#clear")
                check_reader("idle")

                if os.environ.get("SMOL_SOURCE_DIR"):
                    smol = Path(os.environ["SMOL_SOURCE_DIR"]).resolve()
                    site = work / "sample"
                    shutil.copytree(smol / "testdata/sites/sample", site)
                    run("Building smol", ["go", "build", "-o", work / "smol", "."], cwd=smol)
                    run("Signing the smol sample", [work / "smol", "build", "--attest", tool, "--sign-key", fingerprint, site])
                    pages = [site / "public" / f"{slug}.html" for slug in ("article-3", "article-1", "article-2", "reference")]
                    titles = ["Article 3", "Article 1", "Article 2", "Sample Reference"]
                    changed = altered_copy(pages[0], work)
                    public_key = run("Exporting the test public key", ["gpg", "--batch", "--export", fingerprint])
                    assert check_cli(tool, public_key, fingerprint, pages, changed)
                    assert check_pages(reader, fingerprint, pages, changed, titles)
                    check_reader_layout(reader, fingerprint, pages[2])
                assert counts["/reader-image"] == 0, "the local reader fetched an external image"

            report = os.environ.get("ATTEST_SMOKE_REPORT")
            if report: Path(report).write_text(json.dumps(observations, indent=2) + "\n")
            print(f"Live {browser} navigation and local reader checks passed.", flush=True)
        finally:
            server.shutdown()
            server.server_close()
