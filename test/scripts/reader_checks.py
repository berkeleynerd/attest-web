"""Drive the real popup and file input in either browser. No page content in reports."""
import hashlib
import time
from offline_checks import AcceptanceError


class Reader:
    def __init__(self, session):
        api, prefix, page, self.probe, self.version = session
        self.call = lambda method, path, data=None: api(method, prefix + path, data)
        self.click("a.reader")
        for _ in range(100):
            handles = set(self.call("GET", "/window/handles")) - {page, self.probe}
            if handles:
                break
            time.sleep(0.05)
        assert len(handles) == 1, handles
        self.handle = handles.pop()
        self.call("POST", "/window", {"handle": self.handle})
        self.wait_for_picker()

    def wait_for_picker(self):
        for _ in range(100):
            # Firefox may expose the input while the viewer script is still loading.
            if self.evaluate("""
                return document.readyState === 'complete' && !!document.querySelector('#file')?.multiple
                    && !!document.querySelector('#expected')?.textContent;
            """):
                return
            time.sleep(0.05)
        raise AssertionError("The reader's multi-file input did not become ready")

    def element(self, selector, index=0):
        items = self.call("POST", "/elements", {"using": "css selector", "value": selector})
        assert index < len(items), (selector, index, len(items))
        return items[index]["element-6066-11e4-a52e-4f735466cecf"]

    def click(self, selector, index=0):
        if selector.startswith("#list ") or selector == "#clear":
            if self.evaluate("return document.querySelector('#toggle').getAttribute('aria-expanded') === 'false'"):
                self.click("#toggle")
                # Let the browser present the list before sending a pointer action
                # to a position previously occupied by the sandboxed frame.
                self.call("POST", "/execute/async", {"script": """
                    const done = arguments[0];
                    requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
                """, "args": []})
        self.call("POST", f"/element/{self.element(selector, index)}/click", {})

    def evaluate(self, script):
        return self.call("POST", "/execute/sync", {"script": script, "args": []})

    def choose(self, *paths):
        self.call("POST", f"/element/{self.element('#file')}/value", {"text": "\n".join(map(str, paths))})

    def check_list(self, paths):
        assert self.evaluate("return document.querySelector('#file').files.length;") == 0
        labels = self.evaluate("return Array.from(document.querySelectorAll('#list button.open bdi'), b => b.textContent);")
        if labels != [p.name for p in paths]:
            raise AcceptanceError("reading list order or labels differ")
        assert self.evaluate("return document.querySelectorAll('#list button.remove').length;") == len(paths)

    def check_second_tab(self, fingerprint):
        url = self.call("GET", "/url")
        other = self.call("POST", "/window/new", {"type": "tab"})["handle"]
        self.call("POST", "/window", {"handle": other})
        self.call("POST", "/url", {"url": url})
        self.wait_for_picker()
        self.check("idle", fingerprint)
        self.call("DELETE", "/window")
        self.call("POST", "/window", {"handle": self.handle})

    def reload(self):
        self.call("POST", "/refresh", {})
        self.wait_for_picker()

    def check(self, expected, fingerprint, path=None, *, sample_title=None, fixture=False, inspect_preview=None):
        name = path.name if path else ""
        for _ in range(150):
            state, shown = self.evaluate("return [document.querySelector('#status').dataset.state, document.querySelector('#name').textContent];")
            if shown == name and state != "checking":
                break
            time.sleep(0.05)
        if shown != name or state not in ("idle", "verified", "blocked", "failed"):
            raise AcceptanceError("reader did not finish checking the selected file")
        active = self.evaluate("""
            return Array.from(document.querySelectorAll('#list button.open[aria-current="true"] bdi'), b => b.textContent);
        """)
        if path:
            if active != [name]:
                raise AcceptanceError("wrong reading list entry selected")
        else:
            self.check_list([])
        key = self.evaluate("return document.querySelector('#expected').textContent;")
        if "".join(key.split()).upper() != fingerprint:
            raise AcceptanceError("configured signing fingerprint differs from the expected key")
        signer = "".join(self.evaluate("return document.querySelector('#signer').textContent;").split()).upper()
        if state != "verified" and self.evaluate("return !!document.querySelector('iframe');"):
            raise AcceptanceError("preview visible without display approval")
        if state in ("verified", "blocked"):
            if signer != fingerprint:
                raise AcceptanceError("reader did not confirm the expected signer")
        elif signer:
            if (state == "failed" and signer != fingerprint and
                    self.evaluate("return document.querySelector('#message').textContent;") ==
                    "The signature is valid, but the signing key differs from the expected key."):
                raise AcceptanceError("valid signature from an unexpected signer")
            raise AcceptanceError("expected no signer for this result")
        if expected is not None and state != expected:
            raise AcceptanceError(f"expected reader state {expected}, got {state}")
        observation = {"state": state}
        if state == "verified":
            frame = self.evaluate("""
                if (document.querySelectorAll('iframe').length !== 1) return null;
                const frame = document.querySelector('iframe#document');
                if (frame?.getAttribute('sandbox') !== '' || frame.srcdoc.includes('<!--ATTEST EVIDENCE')) return null;
                return frame;
            """)
            if not frame:
                raise AcceptanceError("expected one sandboxed preview without its evidence trailer")
            self.call("POST", "/frame", {"id": frame})
            try:
                for _ in range(100):
                    text = self.evaluate("""
                        if (document.readyState !== 'complete' || !document.body?.getClientRects().length) return null;
                        return document.body.innerText.trim();
                    """)
                    if text:
                        break
                    time.sleep(0.05)
                if not text:
                    raise AcceptanceError("no readable text in preview")
                assert not self.evaluate("return !!document.querySelector('a[href],input,label,script,form,iframe,details,summary');")
                if not self.evaluate("return Array.from(document.images).every(i => i.complete && i.naturalWidth > 0);"):
                    raise AcceptanceError("missing image in preview")
                if sample_title:
                    assert text.startswith(sample_title), sample_title
                    if sample_title == "Article 2":
                        assert "Sample Section" in text
                        assert self.evaluate("return document.querySelectorAll('.note sup').length;") == 3
                elif fixture:
                    assert text == "Signed page Café 日本語"
                if inspect_preview:
                    inspect_preview(text)
                observation.update(characters=len(text), text_hash=hashlib.sha256(text.encode()).hexdigest())
            finally:
                self.call("POST", "/frame/parent", {})
        return observation
