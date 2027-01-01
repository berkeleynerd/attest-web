"""Checks shared by the disposable smol sample and local operator runs."""
import os
import re
import subprocess
import tempfile


def altered_copy(page, work):
    data = bytearray(page.read_bytes())
    end = data.find(b"\n<!--ATTEST EVIDENCE V1\n")
    if end <= 0:
        raise ValueError(f"{page.name} has no signed payload")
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
            records = gpg("--with-colons", "--show-keys").splitlines()
            kinds = [row.split(":")[0] for row in records]
            if kinds.count("pub") != 1 or {"sec", "ssb"}.intersection(kinds):
                raise ValueError("Supply one public OpenPGP certificate only")
            if fingerprint not in [row.split(":")[9] for row in records if row.startswith("fpr:")]:
                raise ValueError("Expected signing fingerprint missing from public certificate")
            gpg("--import")
            ok = True
            for path in [*pages, altered]:
                result = subprocess.run([tool, "verify", "--trusted", fingerprint, path],
                                        env=env, capture_output=True, text=True)
                lines = result.stdout.splitlines()
                verdict = lines[0].split(":")[0] if lines else "ERROR"
                signer = next((line[8:] for line in lines if line.startswith("SIGNER: ")), "")
                print("attest", path.name, verdict, signer, flush=True)
                if path == altered:
                    ok &= (result.returncode, verdict, signer) == (1, "INVALID", "")
                else:
                    ok &= (result.returncode, verdict, signer) == (0, "AUTHENTIC", fingerprint)
            return ok
        finally:
            subprocess.run(["gpgconf", "--kill", "all"], env=env, check=False)


def check_pages(reader, fingerprint, pages, altered, titles=None):
    """Compare verification and display separately, including a return visit."""
    batch = [*pages, altered]
    reader.choose(*batch)
    observations = []
    for index, path in enumerate(pages):
        if index:
            reader.click("#list button.open", index)
        title = titles[index] if titles else None
        observations.append(reader.check(None, fingerprint, path, sample_title=title))
    reader.check_list(batch)
    reader.click("#list button.open", len(pages))
    reader.check("failed", fingerprint, altered)
    reader.click("#list button.open", 0)
    revisit = reader.check(None, fingerprint, pages[0])
    assert revisit == observations[0], (observations[0], revisit)
    reader.click("#clear")
    reader.check("idle", fingerprint)
    reader.choose(*pages)
    reopened = reader.check(None, fingerprint, pages[0])
    assert reopened == observations[0], (observations[0], reopened)
    reader.check_list(pages)
    reader.reload()
    reader.check("idle", fingerprint)
    return all(item["state"] == "verified" for item in observations)
