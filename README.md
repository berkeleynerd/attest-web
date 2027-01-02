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

Use an up-to-date desktop browser. The extension requires Firefox 129.0 or
Chrome 137.0.7151.119 at minimum for native Ed25519 verification. Both
minimums were tested with signed pages on macOS using Firefox and Chrome
for Testing. These requirements apply to the reader. They do not change
the signed document format.

After loading either extension, open its toolbar popup and select **Open offline reader**. In the offline reader, use **Choose files** for one or more
signed `.html` or `.attest.html` files. The limit is 16 MiB per file,
including the evidence trailer.

- **Files** opens and closes the reading list. It starts collapsed for one file
  or a narrow window. The current position distinguishes repeated names.
- The reader checks the first file immediately. Select another row to read
  that page. **Add files** appends a new batch and opens its first file. Entries with
  the same filename remain separate, identified by their list positions.
- From the file picker, press Tab to reach a verified document. Page Down
  scrolls the article. Shift+Tab returns to the picker. Opening **Files**
  focuses the current entry. Escape closes the list from an entry.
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
the expected signing key listed under **Trust**. Open **Verification details** to
inspect the expected fingerprint. A match shows the fingerprint once.
A different signer opens both fingerprints for comparison. An unknown key,
a failed signature check or a valid signature from a different key leaves the
document hidden. A matching signature can still result in **Display blocked**.

Only the verified byte range before the evidence trailer goes to the display
check. The bundled HTML parser (`parse5`) works on UTF-8 text without loading
resources. The reader keeps text, headings, lists, tables and embedded base64
PNG, JPEG, GIF, WebP and AVIF images. It removes author styles, metadata and
link destinations. Numbered `smol` notes and `details` sections expand inline,
with each `summary` shown as a static heading.

The reader also supports a small inline SVG symbol with a plain-text title,
a zero-origin view box, and one closed polygon drawn with integer coordinate
pairs and a solid hex fill. It rebuilds the symbol at text size from those
values. Other SVG, scripts, event handlers, forms, frames, external images,
external style sheets and unsupported markup block display.

The extension gives the filtered content its own styles and displays it in a
sandboxed frame with a restrictive content security policy. Display uses those
same verified bytes without a second read or a URL fetch. The signature covers
the original bytes. The reading view can differ visually from the author's page.

### Prepare a backup reader

The reading list lasts only for the current tab. Prepare a backup so you can
verify and read pages on another device without internet access.

- Back up the signed HTML files on a separate device.
- Save the entire [built folder](#build-and-test) for your browser (`dist-firefox/` or `dist/`) and a copy of these instructions. The manifest alone is insufficient.
- Check the [built-in signing fingerprint](#trust) against an independent record.
- Try **Open offline reader** offline in a fresh profile and again after a browser restart.

### Reopen a temporary Firefox reader

Firefox removes a [temporary add-on](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) when it restarts. Repeat these steps after every restart, even offline.

1. Open `about:debugging` and select **This Firefox**.
2. Choose **Load Temporary Add-on** and select `manifest.json` inside your saved `dist-firefox/` folder.
3. Open **Attested Web** from the extensions menu, select **Open offline reader**, and check the expected fingerprint against your record.
4. Choose your saved HTML files again and check the result before reading.

## Delivered bytes and re-fetches

Ordinary web navigation works independently of the reader. Neither browser
waits for this verification before displaying a web page.

Look for the folded page with an A. Hover over the toolbar button for the
current tab’s status. A check mark requires the delivered page, expected
signer and display checks to agree. A dot means a separately downloaded
copy has a valid signature. An **i** flags a display limitation, **?** an
unconfirmed signer, **!** a failed check or different signer and **…** a
check in progress. A plain icon makes no verification claim.

An open popup shows **Checking signature…** while verification is in progress and
updates when that check finishes. **Page unverified** means there is no verified
result. After switching tabs or reloading, reopen the popup to check the
current document, even if its address is unchanged.

Firefox captures and passes through the actual top-level response with
`webRequest.filterResponseData`. It authenticates only a complete captured
stream associated with a committed navigation. Gzip responses are verified
after browser decompression. Interrupted streams, responses over 16 MiB,
downloads without a committed document, and history restores without a capture
cannot receive an authenticated verdict.

Green also requires the captured response to pass the display-header policy.
The main-frame headers are checked before streaming, and attributed to the same
request, tab, and URL as the captured bytes. A valid body signature with unsupported
headers shows **Display unconfirmed**. Expand **Verification details** for the reason.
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
the displayed document. **This tab isn’t verified** means that only the separate
copy was checked. The popup reads the background result and makes no
independent fetch. Navigation tokens discard stale asynchronous results.
Re-fetches stream at most 16 MiB of decoded bytes and time out after 30 seconds.
Navigating or closing a tab cancels its pending request. Size/timeout/transport
failures produce UNKNOWN, and cannot turn a partial response into a verdict.

The popup shows the host and port for web pages. Expand **Verification details**
for the full address, which response was checked and the verified signing key
when available. The reader link opens a new tab without sending it the address.

| Popup result | Meaning |
|---|---|
| Page signature verified | The delivered page matches the expected key and passed display checks. |
| Display unconfirmed | The signed body matches, but the display checks did not pass. |
| This tab isn’t verified | Only a separate download has a valid signature. Read the explanation for signer status. |
| Signer unconfirmed | The signature is valid without an expected key. |
| Different signer | A different key signed the checked copy. Both fingerprints are shown. |
| Signature check failed | The signature or document integrity check failed. |
| Page unverified | No conclusive result is available. |

`verify-core` supports one binary-document OpenPGP v4 EdDSALegacy signature
(algorithm 22), using Ed25519 and SHA-256/384/512. Other OpenPGP profiles fail
closed to UNKNOWN. GPG remains the general CLI verifier. Text-mode signatures
cannot authenticate exact bytes. Expiration and revocation are not evaluated by
the browser verifier; their verdict names are reserved for future key-policy
support.

## Trust

`src/verify-core/trust.ts` contains the operator-confirmed public key.
Its signing fingerprint is

```
A7BC32B2F3CD42A1920C28A5FF6243929AE05FD8
```

The extension explicitly selects that fingerprint as the expected signer. Test
keys are injected into tests only. No keys or delegation policy are loaded from
the page or fetched from the network. Additional identities and trust-ring
policy remain separate future work.

The library API is `verify(bytes, {knownKeys, expectedFingerprint})`. Without an
expected fingerprint, a signature verified with a known key returns
CRYPTO-VALID. An unavailable public key returns UNKNOWN. Evidence-trailer
metadata is unsigned. The popup uses text nodes for the verified signing key
and for the independently configured key on a mismatch.

The library reports body-byte cryptography independently of HTTP metadata. It
cannot apply the extension's display-header checks without a delivered response.
Malformed or unsupported signatures return UNKNOWN. When a required WebCrypto
operation is missing or unsupported, the result is UNKNOWN with
`cryptoUnavailable: true`. The reader keeps the preview hidden and explains
why it could not check the file. Cryptographically invalid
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
Load `dist/` unpacked in `chrome://extensions`. For Firefox, follow the
[temporary loading steps](#reopen-a-temporary-firefox-reader) now and after each restart.
The local reader needs no additional browser permissions.
Firefox requests `webRequest`, `webRequestBlocking`, `webNavigation`, and host
access to capture responses and associate them with navigation. Chrome uses
host access for its separate re-fetch.

Tests cover signed fixtures, malformed packets/trailers, short MPIs, resource
capture failures, verdict presentation, and navigation races. The differential
test creates a disposable GPG key and compares fresh signatures and adversarial
edits against `attest verify`. It requires Go, GPG, and a peer attest checkout
(`ATTEST_SOURCE_DIR` can specify it). Otherwise that integration test is skipped.

### Regenerate the ordinary test fixtures

After `npm ci`, install Go and GnuPG and keep the `attest` checkout beside
`attest-web`, or set `ATTEST_SOURCE_DIR` to its path. From `attest-web`, run
`npm run fixtures` and then `npm test`. Use a clean working tree because the
command replaces six HTML files and `test/fixtures/public-key.json` together.
Each run creates a fresh signing key, so the signatures and public key change.

The generator builds a temporary CLI and removes its disposable keyring when
it finishes. Only the tests read the generated public key. The extension's
trusted signer and the separate short-component fixture `footgun.html` stay
unchanged. If a file write fails, rerun the generator before using the set.

With sibling checkouts of `attest` and `smol`, run the shared signing check
from the `attest-web` directory. CI runs this in addition to the Node tests
for the Chrome re-fetch, Firefox response capture and local reader.

```sh
(cd ../attest && ../attest-web/node_modules/.bin/tsx --test test/signed-page.test.ts)
```

### Live Firefox and Chrome checks

The live checks inspect each built manifest before running the browser.
When changing a minimum, run the corresponding check with that exact browser
version and a compatible driver as well as with a current browser.

After `npm run build`, set the executable paths for Firefox with geckodriver
0.36 or newer and Chrome for Testing with its matching ChromeDriver. The scripts
use Python 3's standard library and WebDriver. Each browser runs headless in a
temporary profile. No Playwright installation or changes to your usual browser
profile are needed.

```sh
export FIREFOX_BIN=/path/to/firefox GECKODRIVER_BIN=/path/to/geckodriver
export CHROME_BIN=/path/to/chrome CHROMEDRIVER_BIN=/path/to/chromedriver
SMOL_SOURCE_DIR=../smol python3 test/scripts/firefox-smoke.py
SMOL_SOURCE_DIR=../smol python3 test/scripts/chrome-smoke.py
```

CI runs Firefox on Ubuntu and Chrome for Testing on macOS, with Go, GPG
and the sibling checkouts. Each suite creates a
disposable keyring, adds two test public keys only to a temporary extension copy and
serves test pages on loopback. Both check badges for HTML, XHTML, gzip, response
headers, redirects, reloads, history and downloads. When the server delivers
altered bytes first and signed bytes on the next request, Firefox must reject
the delivered page. Chrome must identify the separate copy and leave the tab unverified.
Set `ATTEST_SMOKE_REPORT` to a different JSON path per run to save navigation
observations.

Both suites open the reader through the popup, select files individually and
together, and switch between verified, altered and display-blocked pages. They
check tab isolation, removal, clearing and zero requests for an external image.
With `SMOL_SOURCE_DIR` set, both open all four signed sample pages, check Article
2's numbered notes, revisit Article 3 and verify that reload clears the list.
See the [design acceptance checklist](test/DESIGN.md) for layout, keyboard,
result and visual checks.

### Check your own signed pages locally

Use the same four browser paths and the ordinary `dist/` and `dist-firefox/`
builds. Independently confirm the full fingerprint of the key or subkey that
signed the files. It must match the [configured signer](#trust). Supply a
public OpenPGP export and at least two signed HTML files. Keep these inputs
outside the repository and leave the private key on the signing machine.

```sh
python3 test/scripts/offline-acceptance.py \
  --fingerprint FULL_SIGNING_FINGERPRINT --public-key /path/to/public.asc \
  /path/to/one.html /path/to/two.html
```

The script builds `../attest` offline with Go (override with `ATTEST_SOURCE_DIR`)
and runs `attest verify --trusted` in an isolated public-only GPG keyring.
Use `--browser-only` in place of `--public-key /path/to/public.asc` to skip
the CLI comparison. Both browsers read temporary copies, check the signer and
preview separately, reject a one-byte change, revisit the original, then check
clearing and reload. Results identify files by their position in the command,
starting at 1. A valid signature from an unexpected signer fails the trial
and leaves the preview hidden. Diagnostics omit paths, document text, key
material and raw command output.

The script points each test browser's HTTP and HTTPS proxy at an unused
loopback port. WebDriver stays local. Host network settings stay unchanged.
For a fully disconnected trial, disconnect the host after preparing the tools
and builds, before running the command.
