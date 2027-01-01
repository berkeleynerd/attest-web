# attest-web

A Firefox extension, Chrome extension, and TypeScript library for verifying
`attest` signatures over exact page bytes with native WebCrypto.

The signature is embedded in the page's final evidence comment. Verification
checks the complete signed prefix, both diagnostic hashes, and the OpenPGP
signature against the expected signing fingerprint. A manifest, canonical URL,
allowed-origin list, and resource inventory are optional metadata; none is
required to authenticate authorship of the signed bytes.

## Operator policy before 1.0

The goal is for one operator to sign a document and verify its exact bytes
offline. A valid signature and a match to an independently trusted signer
are separate results. Defer freshness, post-quantum cryptography and protocol
versioning. Existing format markers do not imply a compatibility commitment.
Only the operator can explicitly authorize a 1.0 release. Passing tests or
completing the milestone does not authorize one.

## Read local files offline

After loading either extension, open its toolbar popup and select **Open
signed files**. In the offline reader, use **Choose files** for one or more
signed `.html` or `.attest.html` files. The limit is 16 MiB per file,
including the evidence trailer.

- The reader checks the first file immediately. Select another row to read
  that page. **Add files** appends a new batch and opens its first file. Entries with
  the same filename remain separate, identified by their list positions.
- Use **×** to remove an entry. Removing the current file selects the next
  file, or the previous one if the current file was last.
- Use **Clear list** to discard the list and the displayed page. Reloading,
  navigating away or closing the tab does the same. Switching tabs keeps
  the list in its original tab's memory.
  No local server, saved file paths or extra extension permissions are needed.

The reader waits to read each file until it is selected. Every visit,
including a return to a previously checked file, starts a new check from a
single read. Switching files immediately clears the old document and signer.
The highlighted row shows the current selection. Each result applies only
to that file. Opening a file directly in a browser tab bypasses the reader.

The reader verifies the signature locally and requires
the expected signing key listed under **Trust**. The extension shows the
expected key and any verified signing key above the document. An unknown key,
a failed signature check or a valid signature from a different key leaves the
document hidden. A matching signature can still result in **Display blocked**.

Only the verified byte range before the evidence trailer goes to the display
check. The bundled HTML parser (`parse5`) works on UTF-8 text without loading
resources. The reader keeps text, headings, lists, tables and embedded base64
PNG, JPEG, GIF, WebP and AVIF images. It removes author styles, metadata and
link destinations, and expands `smol`'s numbered checkbox notes inline.
Scripts, event handlers, forms, frames, SVG, external images, external style
sheets and other unsupported markup block display.

The extension gives the filtered content its own styles and displays it in a
sandboxed frame with a restrictive content security policy. Display uses those
same verified bytes without a second read or a URL fetch. The signature covers
the original bytes. The reading view can differ visually from the author's page.

## Delivered bytes and re-fetches

Ordinary web navigation works independently of the reader. Neither browser
waits for this verification before displaying a web page.

Firefox captures and passes through the actual top-level response with
`webRequest.filterResponseData`. It authenticates only a complete captured
stream associated with a committed navigation. Gzip responses are verified
after browser decompression. Interrupted streams, responses over 16 MiB,
downloads without a committed document, and history restores without a capture
cannot receive an authenticated verdict.

Green also requires the captured response to pass the display-header policy.
The main-frame headers are checked before streaming, and attributed to the same
request, tab, and URL as the captured bytes. A valid body signature with unsupported
headers remains yellow **BODY VERIFIED**, with the reason shown in the popup.
The cryptographic result stays AUTHENTIC; unsigned headers are not signed claims.

The supported response is HTTP 200 with exactly one explicit `Content-Type`:
`text/html; charset=utf-8` or `application/xhtml+xml; charset=utf-8`, and a valid
UTF-8 body. Green is withheld for `Link`, `Refresh`, either CSP header,
`Content-Language`, `Content-Disposition`, `Content-Location`, or
`Content-Style-Type`. This conservative policy includes restrictive CSP because
it can suppress signed styles. Missing, conflicting, or unsupported MIME/charset
metadata also withholds green. Ordinary transport/cache headers and gzip remain
supported. These checks cover response interpretation; they do not certify
static-profile conformance or identical rendering across browser settings.

Chrome MV3 verifies a separate `fetch` response. That response can differ from
the displayed document, so successful verification is yellow, labeled
**RE-FETCH VERIFIED**, with an explicit explanation that the displayed page has
not been authenticated. The popup reads the background result and makes no
independent fetch. Navigation tokens discard stale asynchronous results.
Re-fetches stream at most 16 MiB of decoded bytes and time out after 30 seconds.
Navigating or closing a tab cancels its pending request. Size/timeout/transport
failures produce UNKNOWN, and cannot turn a partial response into a verdict.

| Color | Display | Meaning |
|---|---|---|
| Green | AUTHENTIC | Delivered UTF-8 body verifies against the expected key and passes the response-header policy. Firefox only. |
| Yellow | BODY VERIFIED | Delivered body verifies against the expected key; response headers or encoding prevent display assurance. |
| Yellow | RE-FETCH VERIFIED | A separate response verifies; the displayed page remains unauthenticated. |
| Yellow | CRYPTO-VALID | Delivered bytes verify with a known key, without an expected fingerprint. |
| Red | INVALID | Hash/signature failure or a verified signer that differs from the expected key. |
| Gray | UNKNOWN | Missing, malformed, unsupported, or unavailable verification evidence. |

`verify-core` supports one binary-document OpenPGP v4 EdDSALegacy signature
(algorithm 22), using Ed25519 and SHA-256/384/512. Other OpenPGP profiles fail
closed to UNKNOWN. GPG remains the general CLI verifier. Text-mode signatures
cannot authenticate exact bytes. Expiration and revocation are not evaluated by
the browser verifier; their verdict names are reserved for future key-policy
support.

## Trust

`src/verify-core/trust.ts` contains the compiled-in production public key:

```
C6174EFE4839EBCFE724670FAE2EC3CBB111EB87
```

The extension explicitly selects that fingerprint as the expected signer. Test
keys are injected into tests only. No keys or delegation policy are loaded from
the page or fetched from the network. Additional identities and trust-ring
policy remain separate future work.

The library API is `verify(bytes, {knownKeys, expectedFingerprint})`. Without an
expected fingerprint, a signature verified with a known key returns
CRYPTO-VALID. An unavailable public key returns UNKNOWN. Evidence-trailer
metadata is unsigned; the popup displays only the verified fingerprint, using
text nodes rather than interpreting metadata as HTML.

The library reports body-byte cryptography independently of HTTP metadata. It
cannot apply the extension's display-header checks without a delivered response.
Malformed or unsupported signatures return UNKNOWN. Cryptographically invalid
signatures and verified unexpected signers both return INVALID. Only a verified
unexpected signer sets `signerMismatch`, so the reader can distinguish those
outcomes without displaying an unverified key. The GPG-backed CLI
supports more key/signature profiles and evaluates key status, so its labels can
differ without a browser acceptance of unsigned bytes.

## Build and test

Requires a current Node.js with WebCrypto Ed25519 support and npm.

```sh
npm ci
npm test
npm run typecheck
npm run build
```

Builds are written to `dist/` (Chrome MV3) and `dist-firefox/` (Firefox MV2).
Load `dist/` unpacked in `chrome://extensions`, or load
`dist-firefox/manifest.json` temporarily in Firefox's `about:debugging`.
The local reader needs no additional browser permissions.
Firefox requests `webRequest`, `webRequestBlocking`, `webNavigation`, and host
access to capture responses and associate them with navigation. Chrome uses
host access for its separate re-fetch.

Tests cover signed fixtures, malformed packets/trailers, short MPIs, resource
capture failures, verdict presentation, and navigation races. The differential
test creates a disposable GPG key and compares fresh signatures and adversarial
edits against `attest verify`. It requires Go, GPG, and a peer attest checkout
(`ATTEST_SOURCE_DIR` can specify it). Otherwise that integration test is skipped.

With sibling checkouts of `attest` and `smol`, run the shared signing check
from the `attest-web` directory. CI runs this in addition to the Node tests
for the Chrome re-fetch, Firefox response capture and local reader.

```sh
(cd ../attest && ../attest-web/node_modules/.bin/tsx --test test/signed-page.test.ts)
```

A live Firefox acceptance test uses Python's standard library, a Firefox binary,
and geckodriver 0.36 or newer. It creates a temporary browser profile, keyring,
and extension copy with an injected test key, leaving production trust intact:

```sh
SMOL_SOURCE_DIR=../smol FIREFOX_BIN=/path/to/firefox GECKODRIVER_BIN=/path/to/geckodriver \
  python3 test/scripts/firefox-smoke.py
```

It exercises delivered HTML and XHTML, streamed/gzip responses, a response that
changes between requests, redirects, same-URL reloads, and unsigned appended
content. It also serves identical signed bytes under stylesheet Link, Refresh,
permissive/restrictive CSP, language/disposition, and MIME/charset headers; it
checks actual badge colors, visible injected/suppressed CSS content, and header
attribution across reloads/redirects. It opens the reader through the popup,
adds files individually and together, and switches between verified, altered
and display-blocked pages. It checks tab isolation, removal, clearing and zero requests
for a signed external image. With `SMOL_SOURCE_DIR` set, it opens all four
signed sample pages from one selection, checks Article 2's numbered notes,
revisits Article 3 and verifies that reload clears the list. `ATTEST_SMOKE_REPORT`
optionally saves JSON observations. This repository does not deploy or
install the extension automatically.
