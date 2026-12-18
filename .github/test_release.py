"""Simulate GitHub without making network calls or changing repository refs."""
import hashlib
import os
import unittest
from unittest.mock import patch

import release


TAG = "1.3.5-0019-rc.5"
NAME = "synosimpleusbmirror-1.3.5-0019-noarch.spk"
SPK = b"example SPK"
ASSET = dict(name=NAME, size=len(SPK), state="uploaded",
             digest="sha256:" + hashlib.sha256(SPK).hexdigest(),
             browser_download_url=f"https://github.com/owner/repo/releases/download/{TAG}/{NAME}")
CURRENT = dict(id=5, tag_name=TAG, prerelease=True, draft=False, assets=[ASSET],
               published_at="2026-02-05T00:00:00Z")
OLD = dict(CURRENT, id=4, tag_name="1.3.5-0018-rc.4", published_at="2026-02-04T00:00:00Z")


@patch.dict(os.environ, GITHUB_REPOSITORY="owner/repo", GITHUB_REF_NAME=TAG)
class ReleaseTests(unittest.TestCase):
    def test_tag_matches_spk(self):
        for tag in ("v1.3.5", "1.3.5-0019", "1.3.5"):
            self.assertFalse(release.is_prerelease(tag, "1.3.5-0019"))
        self.assertTrue(release.is_prerelease(TAG, "1.3.5-0019"))
        for tag in ("1.3.5-0018-rc.4", "v1.3.6", "1.3.5-test", "1.3.5-rc.5/extra"):
            with self.assertRaises(ValueError):
                release.is_prerelease(tag, "1.3.5-0019")

    def test_compact_rc_tags_are_never_stable(self):
        for tag in ("1.3.7-rc1", "v1.3.7-rc.1", "1.3.7-0025-rc12"):
            self.assertTrue(release.is_prerelease(tag, "1.3.7-0025"))
        self.assertFalse(release.is_prerelease("1.3.7", "1.3.7-0025"))
        for tag in ("1.3.7-rc", "1.3.7-rc..1", "1.3.7-rc1x", "1.3.7-0024-rc1"):
            with self.assertRaises(ValueError):
                release.is_prerelease(tag, "1.3.7-0025")

    def test_only_older_published_previews_retire(self):
        keep = [CURRENT, dict(OLD, prerelease=False), dict(OLD, draft=True),
                dict(OLD, published_at=None), dict(OLD, published_at="2026-03-01T00:00:00Z"),
                dict(OLD, tag_name=TAG)]
        for item in keep:
            self.assertFalse(release.older_preview(item, CURRENT))
        self.assertTrue(release.older_preview(OLD, dict(CURRENT, prerelease=False)))
        with patch.object(release, "releases", return_value=[*keep, OLD]), \
                patch.object(release, "api", return_value=OLD) as api, \
                patch.object(release.subprocess, "check_output", return_value=SPK), \
                patch.object(release.subprocess, "run") as run:
            release.verify_and_clean(CURRENT, TAG, True, NAME, SPK)
            api.assert_called_once_with("releases/4")
            run.assert_called_once()
            command = run.call_args.args[0]
            self.assertEqual(command[:3], ["gh", "release", "delete"])
            self.assertIn("--cleanup-tag", command)
            self.assertEqual(command[-1], OLD["tag_name"])
            run.reset_mock()
            api.return_value = dict(OLD, prerelease=False)
            release.verify_and_clean(CURRENT, TAG, True, NAME, SPK)
            run.assert_not_called()

    def test_failed_checks_preserve_downloads(self):
        with patch.object(release, "releases") as listing, \
                patch.object(release.subprocess, "check_output", return_value=b"wrong data"), \
                patch.object(release.subprocess, "run") as run:
            for changes in (dict(draft=True), dict(prerelease=False), dict(assets=[]),
                            dict(assets=[dict(ASSET, digest="bad")]), {}):
                with self.assertRaises(RuntimeError):
                    release.verify_and_clean(dict(CURRENT, **changes), TAG, True, NAME, SPK)
            listing.assert_not_called()
            run.assert_not_called()

    def test_draft_upload_before_publication(self):
        draft = dict(CURRENT, draft=True, assets=[])
        with patch.object(release.Path, "read_text", return_value='version="1.3.5-0019"'), \
                patch.object(release.Path, "read_bytes", return_value=SPK), \
                patch.object(release, "releases", return_value=[]), \
                patch.object(release.subprocess, "check_output", side_effect=["commit", SPK]), \
                patch.object(release.subprocess, "run") as run, \
                patch.object(release, "api", side_effect=[
                    {"sha": "commit"}, draft, dict(draft, assets=[ASSET]), CURRENT,
                ]) as api:
            release.publish()
            self.assertTrue(api.call_args_list[1].kwargs["draft"])
            self.assertEqual(run.call_args.args[0][:5], ["gh", "release", "upload", TAG, "dist/" + NAME])
            self.assertEqual(api.call_args.args, ("releases/5", "PATCH"))
            self.assertFalse(api.call_args.kwargs["draft"])
            self.assertTrue(api.call_args.kwargs["prerelease"])


if __name__ == "__main__":
    unittest.main()
