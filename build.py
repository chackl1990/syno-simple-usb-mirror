#!/usr/bin/env python3
"""Build the architecture-independent SynoSimpleUSBMirror SPK."""

import argparse
import base64
import gzip
import hashlib
import io
import re
import tarfile
import tempfile
from pathlib import Path


PROJECT = Path(__file__).resolve().parent


def add_file(archive, name, data, mode=0o644):
    entry = tarfile.TarInfo(name)
    entry.mode = mode
    entry.size = len(data)
    archive.addfile(entry, io.BytesIO(data))


def add_tree(archive, directory, prefix, generated=None):
    entry = tarfile.TarInfo(prefix)
    entry.type = tarfile.DIRTYPE
    entry.mode = 0o755
    archive.addfile(entry)
    for path in sorted(directory.iterdir()):
        name = f"{prefix}/{path.name}"
        if path.is_symlink():
            raise ValueError(f"Unexpected symbolic link: {path}")
        if path.is_dir():
            add_tree(archive, path, name, generated)
        elif path.is_file():
            is_executable = name.startswith(("bin/", "scripts/")) or path.suffix == ".cgi"
            data = generated[name] if generated and name in generated else path.read_bytes()
            add_file(archive, name, data, 0o755 if is_executable else 0o644)
        else:
            raise ValueError(f"Unexpected file type: {path}")


def build(source, output_dir):
    metadata = source / "spk"
    info = (metadata / "INFO").read_text(encoding="utf-8")
    fields = dict(re.findall(r'^([a-z0-9_]+)="([^"]*)"$', info, re.MULTILINE))
    package, version = fields["package"], fields["version"]
    if fields["arch"] != "noarch" or not re.fullmatch(r"[a-z0-9]+", package):
        raise ValueError("INFO does not specify a supported package ID.")
    if not re.fullmatch(r"\d+\.\d+\.\d+-\d+", version):
        raise ValueError("INFO does not specify a valid version.")

    payload_source = source / "payload"
    page = (payload_source / "lib/page.html").read_bytes().replace(b"@PACKAGE_VERSION@", version.encode())
    style = re.search(rb"<style>(.*?)</style>", page, re.DOTALL)[1]
    style_hash = base64.b64encode(hashlib.sha256(style).digest())
    index = (payload_source / "ui/index.cgi").read_bytes().replace(b"@STYLE_HASH@", style_hash)
    generated = {"lib/page.html": page, "ui/index.cgi": index}

    payload = io.BytesIO()
    with gzip.GzipFile(fileobj=payload, mode="wb", filename="", mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as pack:
            for name in ("bin", "lib", "ui"):
                add_tree(pack, payload_source / name, name, generated)
    data = payload.getvalue()
    checksum = hashlib.md5(data).hexdigest()  # DSM SPK metadata uses this field.
    info = re.sub(r'^checksum=.*\n?', "", info, flags=re.MULTILINE).rstrip("\n")
    info = f'{info}\nchecksum="{checksum}"\n'.encode()

    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"{package}-{version}-noarch.spk"
    with tempfile.NamedTemporaryFile(dir=output_dir, suffix=".spk", delete=False) as temporary:
        temp_path = Path(temporary.name)
        try:
            with tarfile.open(fileobj=temporary, mode="w", format=tarfile.USTAR_FORMAT) as spk:
                add_file(spk, "INFO", info)
                add_file(spk, "package.tgz", data)
                for name in ("scripts", "conf", "WIZARD_UIFILES"):
                    folder = metadata / name
                    if folder.is_dir():
                        add_tree(spk, folder, name)
                for name in ("PACKAGE_ICON.PNG", "PACKAGE_ICON_256.PNG"):
                    add_file(spk, name, (metadata / name).read_bytes())
            temporary.close()
            temp_path.chmod(0o644)
            temp_path.replace(output)
        finally:
            temp_path.unlink(missing_ok=True)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=PROJECT / "src")
    parser.add_argument("--output-dir", type=Path, default=PROJECT / "dist")
    args = parser.parse_args()
    print(build(args.source, args.output_dir))
