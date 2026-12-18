"""Publish a tagged SPK on GitHub and retire superseded pre-releases."""
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path


def api(path, method="GET", **fields):
    command = ["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}", "-X", method]
    if fields:
        command.extend(["--input", "-"])
    return json.loads(subprocess.check_output(command, input=json.dumps(fields).encode() if fields else None))


def releases():
    data = subprocess.check_output([
        "gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/releases?per_page=100",
        "--paginate", "--jq", ".[] | @json",
    ], text=True)
    return [json.loads(line) for line in data.splitlines()]


def is_prerelease(tag, version):
    base, build = version.split("-")
    match = re.fullmatch(rf"v?{re.escape(base)}(?:-{build})?(-(?:alpha\.|beta\.|rc\.?)\d+)?", tag)
    if not match:
        raise ValueError(f"Tag {tag!r} does not match package version {version}")
    return bool(match[1])


def older_preview(old, current):
    return (old["prerelease"] is True and old["draft"] is False
            and old["id"] != current["id"] and old["tag_name"] != current["tag_name"]
            and old["published_at"] and old["published_at"] < current["published_at"])


def verify_asset(release, name, data):
    assets = [a for a in release["assets"] if a["name"] == name]
    if (len(assets) != 1 or assets[0]["state"] != "uploaded" or assets[0]["size"] != len(data)
            or assets[0]["digest"] != "sha256:" + hashlib.sha256(data).hexdigest()):
        raise RuntimeError("The GitHub release asset does not match the built SPK")
    return assets[0]


def verify_and_clean(current, tag, preview, name, data):
    if (current["draft"] or current["tag_name"] != tag or current["prerelease"] != preview
            or not current["published_at"]):
        raise RuntimeError("Unexpected published release")
    asset = verify_asset(current, name, data)
    repo = os.environ["GITHUB_REPOSITORY"]
    url = f"https://github.com/{repo}/releases/download/{tag}/{name}"
    # Use the same unauthenticated URL as DSM. Never remove an old download on failure.
    if asset["browser_download_url"] != url or subprocess.check_output([
        "curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
        "--max-time", "30", "--retry", "4", "--retry-all-errors", "--retry-delay", "3", url,
    ]) != data:
        raise RuntimeError("Public SPK download verification failed")
    print(f"Verified {url}", flush=True)

    # Snapshot all pages before deleting anything. Recheck each release in case
    # someone promoted it, changed its tag or turned it into a draft meanwhile.
    for old in releases():
        if older_preview(old, current):
            latest = api(f"releases/{old['id']}")
            if latest["tag_name"] == old["tag_name"] and older_preview(latest, current):
                subprocess.run([
                    "gh", "release", "delete", "--repo", repo, "--yes", "--cleanup-tag",
                    "--", old["tag_name"],
                ], check=True)


def publish():
    repo = os.environ["GITHUB_REPOSITORY"]
    tag = os.environ["GITHUB_REF_NAME"]
    version = re.search(r'^version="(\d+\.\d+\.\d+-\d+)"$', Path("src/spk/INFO").read_text(), re.M)[1]
    preview = is_prerelease(tag, version)
    spk = Path(f"dist/synosimpleusbmirror-{version}-noarch.spk")
    data = spk.read_bytes()
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if not data or api(f"commits/{tag}")["sha"] != commit:
        raise RuntimeError("Empty SPK or the release tag no longer points to this build")

    matches = [r for r in releases() if r["tag_name"] == tag]
    if matches:
        # A retry may resume a draft or verify an existing publication. Never overwrite an asset.
        release, = matches
        if release["prerelease"] != preview:
            raise RuntimeError("Existing release type does not match this tag")
    else:
        notes = Path("RELEASE_NOTES.md").read_text().strip()
        base, build = version.split("-")
        if f"v{base} (build {build})" not in notes.split("\n")[0]:
            notes = "Install the SPK under **Assets** using **Package Center → Manual Install**."
        notes += f"\n\nSHA-256 of {spk.name} is " + hashlib.sha256(data).hexdigest()
        release = api("releases", "POST", tag_name=tag, target_commitish=commit, draft=True,
                      prerelease=preview, name=f"SynoSimpleUSBMirror {tag}", body=notes)

    path = f"releases/{release['id']}"
    if release["draft"]:
        if not any(a["name"] == spk.name for a in release["assets"]):
            subprocess.run(["gh", "release", "upload", tag, str(spk), "--repo", repo], check=True)
        draft = api(path)
        if not draft["draft"] or draft["tag_name"] != tag or draft["prerelease"] != preview:
            raise RuntimeError("The release draft changed during the upload")
        verify_asset(draft, spk.name, data)
        release = api(path, "PATCH", draft=False, prerelease=preview,
                      make_latest="false" if preview else "legacy")
    verify_and_clean(release, tag, preview, spk.name, data)


if __name__ == "__main__":
    publish()
