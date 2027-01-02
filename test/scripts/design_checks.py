"""Visual invariants for the packaged UI, using disposable smoke fixtures only."""


def check_icons(api, prefix, icons):
    # Exercise actual browser decoders. Count contrasting pixels on two toolbar
    # backgrounds to catch blank, fully transparent or single-tone exports.
    script = """
        const [icons, done] = arguments;
        (async () => {
            for (const [size, path] of Object.entries(icons)) {
                const image = new Image();
                image.src = chrome.runtime.getURL(path);
                await image.decode();
                const n = Number(size);
                if (image.naturalWidth !== n || image.naturalHeight !== n) return path;
                const canvas = document.createElement("canvas");
                canvas.width = canvas.height = n;
                const ctx = canvas.getContext("2d");
                for (const shade of [32, 255]) {
                    ctx.fillStyle = "rgb(" + [shade, shade, shade].join(",") + ")";
                    ctx.fillRect(0, 0, n, n);
                    ctx.drawImage(image, 0, 0);
                    const rgba = ctx.getImageData(0, 0, n, n).data;
                    let count = 0;
                    for (let i = 0; i < rgba.length; i += 4) {
                        const mean = (rgba[i] + rgba[i+1] + rgba[i+2]) / 3;
                        if (Math.abs(mean - shade) > 100) count++;
                    }
                    if (count < n*n / 10) return [path, shade, count];
                }
            }
            return true;
        })().then(done, e => done(String(e)));
    """
    result = api("POST", prefix + "/execute/async", {"script": script, "args": [icons]})
    assert result is True, ("Icon rendering failed", result)


def check_large_text(reader, fingerprint, article):
    """Double the reader's root text size at narrow width, including the list and key."""
    reader.evaluate("document.documentElement.style.fontSize = '200%'")
    try:
        def check_width():
            assert reader.evaluate("""
                const root = document.documentElement;
                const picker = document.querySelector(".choose");
                return root.scrollWidth <= root.clientWidth && picker.clientWidth > 0
                    && picker.scrollWidth <= picker.clientWidth;
            """), "Reader controls overflow with enlarged text"

        check_width()
        reader.click("#list button.open", 9)
        # Reopen the article at the top and double text in the isolated frame too.
        def heading_bottom(_text):
            bottom = reader.evaluate("""
                document.documentElement.style.fontSize = "200%";
                return document.querySelector("h1").getBoundingClientRect().bottom;
            """)
            heading.append(bottom)

        heading = []
        reader.check("verified", fingerprint, article, sample_title="Article 2", inspect_preview=heading_bottom)
        available = reader.evaluate("""
            const frame = document.querySelector("#document").getBoundingClientRect();
            return Math.min(innerHeight, frame.bottom) - frame.top;
        """)
        assert 0 < heading[0] <= available, ("Heading clipped at double text size", heading[0], available)
        reader.click("#evidence summary")
        check_width()
        assert reader.evaluate("""
            const key = document.querySelector("#expected");
            return key.clientWidth > 0 && key.scrollWidth <= key.clientWidth;
        """), "The fingerprint must wrap at double text size"
        reader.click("#evidence summary")
        reader.click("#toggle")
    finally:
        reader.evaluate("document.documentElement.style.removeProperty('font-size')")
