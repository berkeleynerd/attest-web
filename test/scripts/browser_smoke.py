"""Live navigation and reading-list checks. Only the test copy gets a disposable key."""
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
from live_driver import ROOT, browser_session, check_popup
from offline_checks import altered_copy, check_cli, check_pages
from reader_checks import Reader


def check_firefox(api, prefix, page_handle, probe_handle, origin, counts, mode,
                  header_cases, content_types, altered, observations, fingerprint):
    def query(url=None):
        api("POST", prefix + "/window", {"handle": probe_handle})
        script = "const done=arguments[arguments.length-1]; browser.tabs.query({}).then(async tabs=>{const tab=tabs.find(t=>arguments[0] ? t.url===arguments[0] : t.url.startsWith(arguments[1])); if(!tab){done(null);return;} const page=await browser.runtime.sendMessage({type:'get-verification',tabId:tab.id,url:tab.url}); const badge=await browser.browserAction.getBadgeText({tabId:tab.id}); const color=await browser.browserAction.getBadgeBackgroundColor({tabId:tab.id}); const trace=await browser.runtime.sendMessage({type:'test-events'}); done({page,badge,color,trace});}).catch(e=>done({error:String(e)}));"
        return api("POST", prefix + "/execute/async", {"script": script, "args": [url, origin]})

    def check(path, expected=None, green=True):
        api("POST", prefix + "/window", {"handle": page_handle})
        api("POST", prefix + "/url", {"url": origin + path})
        result = None
        for _ in range(100):
            result = query(origin + path)
            if result and result.get("page", {}).get("byteSource") == "exact-response": break
            if expected is None and result and result.get("page", {}).get("result", {}).get("verdict") == "UNKNOWN": break
            time.sleep(0.05)
        assert result and "page" in result, (path, result)
        verdict = result["page"]["result"]["verdict"]
        if expected:
            if verdict != expected or expected == "AUTHENTIC" and result["page"].get("responsePolicy", {}).get("allowed") is not green:
                print(json.dumps([event for event in result["trace"] if event.get("details", {}).get("url") == origin + path], indent=2), flush=True)
            assert verdict == expected, (path, result)
            if expected == "AUTHENTIC":
                assert result["page"]["result"]["signerFingerprint"] == fingerprint, result
                assert result["page"].get("responsePolicy", {}).get("allowed") is green, (path, result)
                assert (result["badge"] == "✓") is green, (path, result)
                assert (result["color"][:3] == [76, 175, 80]) is green, (path, result)
                if not green: assert result["color"][:3] == [255, 235, 59], (path, result)
        else: assert verdict != "AUTHENTIC" and result["badge"] != "✓", (path, result)
        observations.append({"path": path, **{k: result[k] for k in ["page", "badge", "color"]}})
        print(path, verdict, result["page"]["byteSource"], "green" if result["badge"] == "✓" else "not green", flush=True)
        return result

    for path in ["/signed", "/gzip", "/xml"]: check(path, "AUTHENTIC")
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
    for _ in range(100):
        result = query(origin + "/plain")
        if result and result.get("page", {}).get("result", {}).get("verdict") == "UNKNOWN": break
        time.sleep(0.05)
    assert result and result["badge"] != "✓" and result["page"]["result"]["verdict"] == "UNKNOWN", result
    print("/header-refresh destination UNKNOWN", flush=True)
    check("/alternate", "INVALID")
    assert counts["/alternate"] == 1, "Firefox verified a second response instead of delivered bytes"
    check("/appended")
    check("/plain")
    check("/reload", "AUTHENTIC")
    check_popup(api, prefix, origin + "/reload", "AUTHENTIC", "exact-response", fingerprint)
    mode["headers"] = [("Link", '</unsigned.css>; rel="stylesheet"')]
    check("/reload", "AUTHENTIC", green=False)
    check_popup(api, prefix, origin + "/reload", "BODY VERIFIED", "exact-response", fingerprint)
    mode["headers"] = []
    check("/reload", "AUTHENTIC")
    mode["reload"] = altered
    check("/reload", "INVALID")
    check_popup(api, prefix, origin + "/reload", "INVALID", "exact-response")
    # A server redirect must verify the final delivered document.
    for path, target, green in [("/redirect", "/signed", True), ("/redirect-unsupported", "/signed", True), ("/redirect-to-unsupported", "/header-link", False)]:
        api("POST", prefix + "/window", {"handle": page_handle})
        api("POST", prefix + "/url", {"url": origin + path})
        for _ in range(100):
            result = query(origin + target)
            if result and result.get("page", {}).get("result", {}).get("verdict") == "AUTHENTIC": break
            time.sleep(0.05)
        assert result["page"]["result"]["verdict"] == "AUTHENTIC", result
        assert result["page"].get("responsePolicy", {}).get("allowed") is green, result
        assert (result["badge"] == "✓") is green, result
        print(path, "AUTHENTIC", "green" if green else "not green", flush=True)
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
    api("POST", prefix + "/execute/sync", {"script": "window.location.href=arguments[0]; return null;", "args": [origin + "/attachment"]})
    for _ in range(100):
        if counts["/attachment"]: break
        time.sleep(0.05)
    assert counts["/attachment"], "download request did not start"
    result = query()
    assert result and "page" in result, result
    assert result["page"]["result"]["verdict"] != "AUTHENTIC" and result["badge"] != "✓", result
    print("/attachment UNKNOWN (displayed page not replaced by the signed download)", flush=True)


def run_smoke(browser):
    # Check the built artifact before creating the disposable test copy.
    dist = ROOT / ("dist-firefox" if browser == "firefox" else "dist")
    manifest = json.loads((dist / "manifest.json").read_text(encoding="utf-8"))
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
        cleanup.callback(subprocess.run, ["gpgconf", "--kill", "all"], env=env, check=False)

        def run(args, **kwargs):
            return subprocess.check_output([str(arg) for arg in args], env=env, stderr=subprocess.PIPE, **kwargs)

        tool = work / "attest"
        run(["go", "build", "-o", tool, "."], cwd=source)
        run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-generate-key", "Browser Test <browser@example.invalid>", "ed25519", "sign", "1d"])
        fields = [line.split(":") for line in run(["gpg", "--batch", "--with-colons", "--with-key-data", "--list-keys"]).decode().splitlines()]
        fingerprint = next(line[9] for line in fields if line[0] == "fpr")
        point = next(line[3] for line in fields if line[:2] == ["pkd", "1"])
        assert re.fullmatch("40[0-9A-Fa-f]{64}", point)
        payload = '<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><meta charset="utf-8" /><title>Browser Test</title><style>/*<![CDATA[*/p::before{content:"A & B < C"}/*]]>*/</style></head><body><p>Signed page Café 日本語</p></body></html>\n'.encode()
        input_file, signed_file = work / "input.html", work / "signed.html"
        input_file.write_bytes(payload)
        run([tool, "sign", "-k", fingerprint, "-o", signed_file, input_file])
        signed = signed_file.read_bytes()
        altered = signed.replace(b"Signed page", b"Forged page", 1)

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
    for (const [name, extra] of [['onBeforeRequest', []], ['onHeadersReceived', ['responseHeaders']], ['onErrorOccurred', []]]) {
     const args = [details => testEvents.push({name, details}), {urls:['http://*/*','https://*/*'], types:['main_frame']}];
     if (name !== 'onErrorOccurred') args.push(extra);
     browser.webRequest[name].addListener(...args);
    }
    """
            background.write_text(background_text.replace('const delivered = new DeliveredPages(results, badge);', 'const delivered = new DeliveredPages(results, badge);' + trace))
        (sources / "verify-core/trust.ts").write_text(
            f'export const EXPECTED_FINGERPRINT = "{fingerprint}";\n'
            f'export const TRUSTED_KEYS: Record<string,string> = {json.dumps({fingerprint: point[2:]})};\n'
        )
        build = """
const [modules, entry, outfile] = process.argv.slice(1);
require(modules + "/esbuild").buildSync({entryPoints: [entry], outfile, nodePaths: [modules],
                                        bundle: true, format: "iife", target: "es2022"});
"""
        for entry in ("background", "viewer/viewer"):
            run(["node", "-e", build, ROOT / "node_modules",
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
                if self.path == "/delayed" and counts[self.path] == 2:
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
                check_popup(*session[:2], None, "UNKNOWN", "unavailable")
                navigation = check_firefox if browser == "firefox" else check_chrome
                navigation(*session[:4], origin, counts, mode, header_cases, content_types,
                           altered, observations, fingerprint)
                reader = Reader(session)

                def check_reader(state, path=None, title=None):
                    reader.check(state, fingerprint, path, sample_title=title, fixture=True)

                def sign_local(name, body):
                    path = work / name
                    input_file.write_text(f'<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>{body}</body></html>', encoding="utf-8")
                    run([tool, "sign", "-k", fingerprint, "-o", path, input_file])
                    return path

                paragraph = "<p>Signed page Café 日本語</p>"
                local = signed_file
                renamed = work / "local.attest.html"
                shutil.copyfile(local, renamed)
                invalid = work / "invalid.html"
                invalid.write_bytes(local.read_bytes().replace(b"Signed page", b"Forged page", 1))
                blocked = sign_local("blocked.html", paragraph + f'<img src="{origin}/reader-image">')
                # Picking one more file appends it and opens the new selection.
                for path, state in [(local, "verified"), (invalid, "failed"), (renamed, "verified"), (blocked, "blocked")]:
                    reader.choose(path)
                    check_reader(state, path)
                reader.check_list([local, invalid, renamed, blocked])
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
                reader.click("#clear")
                check_reader("idle")

                if os.environ.get("SMOL_SOURCE_DIR"):
                    smol = Path(os.environ["SMOL_SOURCE_DIR"]).resolve()
                    site = work / "sample"
                    shutil.copytree(smol / "testdata/sites/sample", site)
                    run(["go", "build", "-o", work / "smol", "."], cwd=smol)
                    run([work / "smol", "build", "--attest", tool, "--sign-key", fingerprint, site])
                    pages = [site / "public" / f"{slug}.html" for slug in ("article-3", "article-1", "article-2", "reference")]
                    titles = ["Article 3", "Article 1", "Article 2", "Sample Reference"]
                    changed = altered_copy(pages[0], work)
                    public_key = run(["gpg", "--batch", "--export", fingerprint])
                    assert check_cli(tool, public_key, fingerprint, pages, changed)
                    assert check_pages(reader, fingerprint, pages, changed, titles)
                assert counts["/reader-image"] == 0, "the local reader fetched an external image"

            report = os.environ.get("ATTEST_SMOKE_REPORT")
            if report: Path(report).write_text(json.dumps(observations, indent=2) + "\n")
            print(f"Live {browser} navigation and local reader checks passed.", flush=True)
        finally:
            server.shutdown()
            server.server_close()
