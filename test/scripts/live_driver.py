"""W3C WebDriver sessions for the two unpacked extension builds."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import time
import urllib.error
import urllib.request
import uuid
import zipfile


ROOT = Path(__file__).resolve().parents[2]


def check_contrast(view):
    def luminance(color):
        rgb = re.fullmatch(r"rgb\((\d+), (\d+), (\d+)\)", color)
        assert rgb, f"Expected an opaque popup color, got {color}"
        channels = (int(v) / 255 for v in rgb.groups())
        linear = (v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in channels)
        return sum(v * weight for v, weight in zip(linear, (0.2126, 0.7152, 0.0722)))

    dark, light = sorted(map(luminance, view["colors"]))
    assert (light + 0.05) / (dark + 0.05) >= 4.5, view


def check_popup(api, prefix, url, label, source, fingerprint=None, *, delayed=False):
    """Load the packaged popup with the fixture tab active. None selects the probe itself."""
    script = """
        const [url, delayed, done] = arguments;
        const ext = typeof browser === "undefined" ? chrome : browser;
        (async () => {
            const probe = await ext.tabs.getCurrent();
            const target = url ? (await ext.tabs.query({})).find(t => t.url === url) : probe;
            const frame = document.createElement("iframe");
            try {
                await ext.tabs.update(target.id, {active: true});
                // The probe stays in the background while the popup queries the real active tab.
                await new Promise(resolve => {
                    frame.onload = resolve;
                    frame.src = ext.runtime.getURL("popup/popup.html?smoke");
                    document.body.append(frame);
                });
                const app = frame.contentDocument.querySelector("#app");
                function read() {
                    const heading = app.querySelector(".verdict");
                    const style = frame.contentWindow.getComputedStyle(heading);
                    return {label: heading.innerText, text: app.innerText, colors: [style.color, style.backgroundColor]};
                }
                const changed = () => new Promise(resolve => {
                    const observer = new MutationObserver(() => { observer.disconnect(); resolve(); });
                    observer.observe(app, {childList: true, subtree: true, characterData: true});
                });
                if (app.textContent === "Verifying...") await changed();
                const pending = delayed ? read() : null;
                if (delayed) {
                    await fetch(new URL("/release-delayed", url));
                    while (read().label === "CHECKING") await changed();
                }
                return {...read(), pending, url: target.url};
            } finally {
                frame.remove();
                await ext.tabs.update(probe.id, {active: true});
            }
        })().then(done, error => done({error: String(error)}));
    """
    result = api("POST", prefix + "/execute/async", {"script": script, "args": [url, delayed]})
    assert result.get("label") == label, result
    check_contrast(result)
    if delayed:
        pending = result["pending"]
        assert pending["label"] == "CHECKING" and "Verified signing key:" not in pending["text"], pending
        check_contrast(pending)
    assert f"Checked: {source} of {result['url']}" in result["text"], result
    if fingerprint:
        assert "Verified signing key: " + fingerprint in result["text"], result
    else:
        assert "Verified signing key:" not in result["text"], result
    print("popup", label, source, flush=True)


@contextmanager
def browser_session(browser, extension, work, *, offline=False):
    """Start a driver on loopback with a disposable browser profile."""
    if not __debug__:
        raise RuntimeError("Browser checks require Python assertions")
    firefox = browser == "firefox"
    binary = os.environ["FIREFOX_BIN" if firefox else "CHROME_BIN"]
    driver_bin = os.environ["GECKODRIVER_BIN" if firefox else "CHROMEDRIVER_BIN"]
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    if firefox:
        addon = work / "addon.zip"
        with zipfile.ZipFile(addon, "w") as target:
            for path in extension.rglob("*"):
                if path.is_file():
                    target.write(path, str(path.relative_to(extension)))
        extension_id = str(uuid.uuid4())
        popup = f"moz-extension://{extension_id}/popup/popup.html"
        args = [driver_bin, "--allow-system-access", "--host", "127.0.0.1", "--port", str(port)]
        options = {"binary": binary, "args": ["-headless"], "prefs": {
            "extensions.webextensions.uuids": json.dumps({"attest-web@idril.is": extension_id}),
            "browser.shell.checkDefaultBrowser": False,
            "browser.download.folderList": 2, "browser.download.dir": str(work),
            "browser.helperApps.neverAsk.saveToDisk": "text/html,application/octet-stream",
            "network.dns.disablePrefetch": True, "network.prefetch-next": False,
        }}
        caps = {"browserName": browser, "moz:firefoxOptions": options}
    else:
        # Chromium assigns an unpacked extension without a manifest key an
        # ID derived from the absolute directory, using the letters a through p.
        path = str(extension.resolve())
        extension_id = hashlib.sha256(os.fsencode(path)).hexdigest()[:32].translate(
            str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
        popup = f"chrome-extension://{extension_id}/popup/popup.html"
        args = [driver_bin, f"--port={port}"]
        if not offline:
            args.append("--verbose")  # Include Chrome startup errors in the disposable smoke log.
        options = {"binary": binary, "enableExtensionTargets": True, "args": [
            "--headless", "--disable-background-networking", "--no-first-run",
            f"--load-extension={path}", f"--disable-extensions-except={path}",
        ], "prefs": {"download.default_directory": str(work), "download.prompt_for_download": False}}
        caps = {"browserName": browser, "goog:chromeOptions": options}

    # Reserve an unlistened local port for the offline HTTP(S) proxy. No
    # application traffic goes to a real proxy. WebDriver stays on loopback.
    with socket.socket() as sink, (work / "driver.log").open("wb") as log:
        if offline:
            sink.bind(("127.0.0.1", 0))
            dead = f"127.0.0.1:{sink.getsockname()[1]}"
            caps["proxy"] = {"proxyType": "manual", "httpProxy": dead, "sslProxy": dead}
        else:
            caps["proxy"] = {"proxyType": "direct"}
        driver = subprocess.Popen(args, stdout=log, stderr=log)
        prefix = None
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def api(method, endpoint, body=None):
            data = json.dumps(body).encode() if body is not None else None
            req = urllib.request.Request(f"http://127.0.0.1:{port}{endpoint}", data=data,
                                         method=method, headers={"Content-Type": "application/json"})
            try:
                with opener.open(req, timeout=120 if endpoint == "/session" else 45) as response:
                    value = json.load(response).get("value")
            except urllib.error.HTTPError as exc:
                raise RuntimeError(exc.read().decode()) from exc
            if isinstance(value, dict) and "error" in value:
                raise RuntimeError(value)
            return value

        try:
            for _ in range(150):
                if driver.poll() is not None:
                    raise RuntimeError("WebDriver exited before startup")
                try:
                    api("GET", "/status")
                    break
                except OSError:
                    time.sleep(0.1)
            else:
                raise TimeoutError("WebDriver did not start")
            session = api("POST", "/session", {"capabilities": {"alwaysMatch": caps}})
            prefix = "/session/" + session["sessionId"]
            version = session["capabilities"]["browserVersion"]
            print(browser, version, flush=True)
            if firefox:
                api("POST", prefix + "/moz/addon/install", {"path": str(addon), "temporary": True})
            page = api("GET", prefix + "/window")
            probe = api("POST", prefix + "/window/new", {"type": "tab"})["handle"]
            api("POST", prefix + "/window", {"handle": probe})
            api("POST", prefix + "/url", {"url": popup})
            yield api, prefix, page, probe, version
        except Exception:
            if not offline:
                log.flush()
                print((work / "driver.log").read_text(errors="replace")[-3500:])
            raise
        finally:
            if prefix:
                try:
                    api("DELETE", prefix)
                except Exception:
                    pass
            driver.terminate()
            try:
                driver.wait(timeout=10)
            except subprocess.TimeoutExpired:
                driver.kill()
                driver.wait()
