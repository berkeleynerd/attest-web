"""Checks shared by the disposable smol sample and local operator runs."""
from contextlib import contextmanager
import os
import re
import subprocess
import tempfile


class AcceptanceError(Exception):
    """A diagnostic safe to display without command arguments or private inputs."""


@contextmanager
def phase(label):
    try:
        yield
    except AcceptanceError as exc:
        raise AcceptanceError(f"{label}: {exc}") from None
    except subprocess.CalledProcessError as exc:
        raise AcceptanceError(f"{label}: command exited with status {exc.returncode}") from None
    except OSError as exc:
        reason = os.strerror(exc.errno) if exc.errno else type(exc).__name__
        raise AcceptanceError(f"{label}: {reason}") from None
    except Exception as exc:
        # Driver responses, assertion values and process errors can contain page data.
        raise AcceptanceError(f"{label}: {type(exc).__name__}") from None


def altered_copy(page, work):
    data = bytearray(page.read_bytes())
    end = data.find(b"\n<!--ATTEST EVIDENCE V1\n")
    if end <= 0:
        raise AcceptanceError("no signed payload in page 1")
    # Change one ASCII letter in the payload, preserving length and trailer.
    match = re.search(rb">[^<]*?([a-zA-Z])", data[:end])
    data[match.start(1) if match else 0] ^= 1
    altered = work / "one-byte-change.html"
    altered.write_bytes(data)
    return altered


def check_cli(tool, public_key, fingerprint, pages, altered):
    """Import one public certificate into an empty reader keyring."""
    with tempfile.TemporaryDirectory(prefix="attest-reader-") as home:
        env = dict(os.environ, GNUPGHOME=home)

        def gpg(*args):
            return subprocess.run(["gpg", "--batch", "--no-options", *args], input=public_key,
                                  env=env, capture_output=True, check=True).stdout.decode()

        try:
            with phase("inspect public certificate"):
                records = gpg("--with-colons", "--show-keys").splitlines()
            kinds = [row.split(":")[0] for row in records]
            if kinds.count("pub") != 1 or {"sec", "ssb"}.intersection(kinds):
                raise AcceptanceError("supply one public OpenPGP certificate only")
            if fingerprint not in [row.split(":")[9] for row in records if row.startswith("fpr:")]:
                raise AcceptanceError("expected signing fingerprint missing from public certificate")
            with phase("import public certificate"):
                gpg("--import")
            ok = True
            for index, path in enumerate([*pages, altered], 1):
                label = "CLI altered copy" if path == altered else f"CLI page {index}"
                with phase(label):
                    result = subprocess.run([tool, "verify", "--trusted", fingerprint, path],
                                            env=env, capture_output=True, text=True)
                lines = result.stdout.splitlines()
                verdict = lines[0].split(":")[0] if lines else "ERROR"
                signer = next((line[8:] for line in lines if line.startswith("SIGNER: ")), "")
                expected = (1, "INVALID", "") if path == altered else (0, "AUTHENTIC", fingerprint)
                if (result.returncode, verdict, signer) == expected:
                    detail = verdict
                else:
                    ok = False
                    if verdict == "INVALID" and signer and signer != fingerprint:
                        detail = "valid signature from an unexpected signer"
                    elif result.returncode not in (0, 1):
                        detail = f"verification command exited with status {result.returncode}"
                    elif path == altered:
                        detail = "expected INVALID and no signer"
                    else:
                        detail = "expected AUTHENTIC with the configured signer"
                print(label, detail, flush=True)
            return ok
        finally:
            subprocess.run(["gpgconf", "--kill", "all"], env=env, capture_output=True, check=False)


def check_pages(reader, fingerprint, pages, altered, titles=None):
    """Compare verification and display separately, including a return visit."""
    batch = [*pages, altered]
    with phase("select pages and altered copy"):
        reader.choose(*batch)
    observations = []
    for index, path in enumerate(pages):
        with phase(f"reader page {index + 1}"):
            if index:
                reader.click("#list button.open", index)
            title = titles[index] if titles else None
            observations.append(reader.check(None, fingerprint, path, sample_title=title))
            print(f"reader page {index + 1}", observations[-1]["state"], flush=True)
    with phase("check reading list order"):
        reader.check_list(batch)
    with phase("reject altered copy of page 1"):
        reader.click("#list button.open", len(pages))
        reader.check("failed", fingerprint, altered)
        if reader.evaluate("return document.querySelector('#message').textContent;") != "The file failed the signature check.":
            raise AcceptanceError("expected a failed signature check")
    with phase("revisit page 1"):
        reader.click("#list button.open", 0)
        if reader.check(None, fingerprint, pages[0]) != observations[0]:
            raise AcceptanceError("reader result changed")
    with phase("clear reading list"):
        reader.click("#clear")
        reader.check("idle", fingerprint)
    with phase("reopen page 1"):
        reader.choose(*pages)
        if reader.check(None, fingerprint, pages[0]) != observations[0]:
            raise AcceptanceError("reader result changed")
        reader.check_list(pages)
    with phase("reload empty reader"):
        reader.reload()
        reader.check("idle", fingerprint)
    return all(item["state"] == "verified" for item in observations)
