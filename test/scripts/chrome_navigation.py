"""Live MV3 navigation checks against the shared loopback fixture."""

import time

from live_driver import LONG_PAGE_PATH, check_popup


def check_chrome(api, prefix, page_handle, probe_handle, origin, counts, mode,
                 header_cases, content_types, altered, observations, fingerprint, other_fingerprint):
    def post(endpoint, body=None):
        return api("POST", prefix + endpoint, body or {})

    def focus(handle):
        post("/window", {"handle": handle})

    # The popup probe can query the installed extension's actual worker and badge.
    # Wait for a final result even for UNKNOWN.
    probe = """
        const [url, done] = arguments;
        (async () => {
            const tab = (await chrome.tabs.query({})).find(t => t.url === url);
            if (!tab || tab.pendingUrl || tab.status !== "complete") return null;
            const tabId = tab.id;
            const page = await chrome.runtime.sendMessage({type: "get-verification", tabId, url});
            const badge = await chrome.action.getBadgeText({tabId});
            const color = await chrome.action.getBadgeBackgroundColor({tabId});
            const title = await chrome.action.getTitle({tabId});
            return {page, badge, title, color};
        })().then(done, e => done({error: String(e)}));
    """

    def result_for(path, verdict, minimum_requests):
        focus(probe_handle)
        badge, color, title = {
            "AUTHENTIC": ("•", [255, 235, 59], "Separate copy verified · This tab is unverified"),
            "INVALID": ("!", [244, 67, 54], "Separate copy · different signer" if path == "/other-key"
                        else "Separate copy · signature check failed"),
            "UNKNOWN": ("", [158, 158, 158], "Page unverified · Open offline reader"),
        }[verdict]
        for _ in range(100):
            result = post("/execute/async", {"script": probe, "args": [origin + path]})
            if result:
                assert "error" not in result, result
                assert result["badge"] != "✓" and result["color"][:3] != [76, 175, 80], result
                page = result["page"]
                if (counts[path] >= minimum_requests and page["byteSource"] == "refetch"
                        and page["result"]["verdict"] == verdict and result["badge"] == badge
                        and result["color"][:3] == color and result["title"] == "Attested Web · " + title):
                    assert page["url"] == origin + path and "responsePolicy" not in page, page
                    if verdict == "AUTHENTIC":
                        assert page["result"]["signerFingerprint"] == fingerprint, page
                    observations.append({"path": path, **result})
                    print(path.split("?")[0], verdict, "refetch", badge, color, flush=True)
                    return
            time.sleep(0.05)
        raise AssertionError((path, verdict, counts[path], minimum_requests, result))

    def visit(path, verdict="AUTHENTIC", target=None, refresh=False):
        target = target or path
        before = counts[target]
        focus(page_handle)
        if refresh:
            post("/refresh")
        else:
            post("/url", {"url": origin + path})
        if path in ("/alternate", "/header-csp-permissive", "/header-csp-restrictive"):
            display = post("/execute/sync", {"script": """
                const p = document.querySelector("p");
                return {text: p.textContent, before: getComputedStyle(p, "::before").content};
            """, "args": []})
            if path == "/alternate":
                assert display["text"].startswith("Forged page"), display
            elif path == "/header-csp-permissive":
                assert "A & B < C" in display["before"], display
            else:
                assert display["before"] == "none", display
        result_for(target, verdict, before + 2)

    for path in ("/signed", "/gzip", "/xml", *header_cases, *content_types):
        if path != "/header-refresh":
            visit(path)
    visit(LONG_PAGE_PATH)
    check_popup(api, prefix, origin + LONG_PAGE_PATH, "This tab isn’t verified", "refetch", fingerprint)

    # The displayed response is altered, while the re-fetch gets valid bytes.
    # Even with a matching fingerprint, Chrome must show a separate-copy badge.
    visit("/alternate")
    check_popup(api, prefix, origin + "/alternate", "This tab isn’t verified", "refetch", fingerprint)
    assert counts["/alternate"] == 2, counts
    # Hold only the re-fetch until the open popup has shown its pending state.
    focus(page_handle)
    post("/url", {"url": origin + "/delayed"})
    focus(probe_handle)
    try:
        assert mode["waiting"].wait(5), "re-fetch did not start"
        check_popup(api, prefix, origin + "/delayed", "This tab isn’t verified", "refetch", fingerprint, delayed=True)
        assert counts["/delayed"] == 2 and counts["/release-delayed"] == 1, counts
    finally:
        mode["release"].set()
    visit("/appended", "UNKNOWN")
    visit("/plain", "UNKNOWN")
    check_popup(api, prefix, origin + "/plain", "Page unverified", "refetch")
    visit("/other-key", "INVALID")
    check_popup(api, prefix, origin + "/other-key", "Different signer", "refetch",
                other_fingerprint, expected_key=fingerprint)
    visit("/reload")
    mode["headers"] = header_cases["/header-link"]
    visit("/reload", refresh=True)
    mode["headers"] = []
    mode["reload"] = altered
    visit("/reload", "INVALID", refresh=True)
    check_popup(api, prefix, origin + "/reload", "Signature check failed", "refetch")
    visit("/redirect", target="/signed")
    visit("/redirect-unsupported", target="/signed")
    visit("/redirect-to-unsupported", target="/header-link")

    # A restored document may use the back/forward cache. Require a fresh
    # extension request even if the browser does not request the page again.
    visit("/signed")
    visit("/plain", "UNKNOWN")
    before = counts["/signed"]
    focus(page_handle)
    post("/back")
    result_for("/signed", "AUTHENTIC", before + 1)

    before = counts["/plain"]
    visit("/header-refresh")
    focus(page_handle)
    for _ in range(120):
        if counts["/plain"] > before:
            break
        time.sleep(0.05)
    result_for("/plain", "UNKNOWN", before + 2)

    # A download must not turn the unsigned page left in the tab into a
    # verified document. The browser profile sends downloads to the test dir.
    focus(page_handle)
    post("/execute/sync", {"script": "location.href = arguments[0];", "args": [origin + "/attachment"]})
    for _ in range(100):
        if counts["/attachment"]:
            break
        time.sleep(0.05)
    assert counts["/attachment"], "download request did not start"
    result_for("/plain", "UNKNOWN", before + 2)
    assert counts["/attachment"] == 1, "the extension re-fetched a download"
