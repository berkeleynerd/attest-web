# Attested Web design acceptance

Run the [live browser suites](../README.md#live-firefox-and-chrome-checks)
with `SMOL_SOURCE_DIR` set. Use the sibling attest and smol checkouts.
Build both extensions first. The scripts exercise temporary extension copies
with two disposable signing keys and generated pages. They never need a
personal keyring, installed extension or published site.

## What the suites check

| Task | Expected result |
| --- | --- |
| Identify the extension | The packaged action and extension icons agree. The browser decodes the expected dimensions. The mark remains distinguishable against light and dark backgrounds. |
| Check a page | Only the delivered page with the expected signer and passing display checks gets a check mark. Chrome identifies a separately downloaded copy even when its contents differ from the tab. |
| Change results | Exercise pending, verified, unverified, failed, different signer and restricted display results. Reloading the same address can change the badge, title and popup. |
| Inspect evidence | A long address wraps below the reader action. A verified mismatch opens both fingerprints. Failed signatures show no verified fingerprint. |
| Start reading | At 1280 × 800 a single file opens without the list. At 520 × 690 ten files open with the list collapsed. The frame occupies at least half the window and the Article 2 heading fits inside it. |
| Switch files | The current entry remains visible when opening a list of duplicate names. Removal, clearing, tab isolation and repeat checks still work. |
| Use the keyboard | From the file picker, Tab enters the verified article. Page Down scrolls the article. Shift+Tab returns to the picker. Open Files with Space and use Escape to return. |
| Enlarge text | At narrow width, double the root text size in both the reader and the article. The heading remains visible, and the controls and expanded fingerprint fit without horizontal scrolling. |
| Withhold a page | External resources remain unloaded. A wrong signer, failed check, missing key or blocked display leaves no document frame. The reader explains how to proceed. |

The unit suite also covers a valid signature without a configured expected
key. The ordinary extension has an expected key configured.

## Checks for a person using the installed extension

Use sample files in a temporary profile. Keep private file paths, keys and
browsing history out of screenshots. Repeat in Chrome and Firefox.

- Pin the extension. Inspect the native icon and tooltip at normal size on
  light and dark toolbars. Confirm the document shape is recognizable and
  that the badge leaves enough of the mark visible.
- Open the popup on an ordinary page. The next step should be apparent
  without opening details. Check that expanding a long address keeps the
  reader action and all evidence reachable.
- Ask a reader which copy Chrome verified and whether the page in the tab
  could differ. Compare their answer with Firefox on a signed response.
- Open one signed file and then ten files. Repeat at 200% browser zoom and
  with increased contrast. Check wrapping, current selection, keyboard focus
  and returning from a long article to the list.
- With a screen reader, switch between successful, blocked and changed
  files. Listen for a short result. Full addresses and fingerprints should
  be available on request, outside the automatic announcement.

The automated checks inspect the packaged popup in a test frame. They do
not measure native toolbar cropping, browser zoom, spoken output or human
understanding. Record those observations separately.
