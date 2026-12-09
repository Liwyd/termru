#!/usr/bin/env python3
"""The Google Play bundle checks accept the Play edition and reject a self-updating one."""

import importlib.util
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("play", Path(__file__).with_name("verify-play-bundle.py"))
play = importlib.util.module_from_spec(spec)
spec.loader.exec_module(play)

WANT = {"package": "com.liwyd.termru", "versionCode": "5002", "versionName": "0.5.2"}
ROOT = Path(__file__).resolve().parent.parent

MANIFEST = """<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    android:versionCode="5002"
    android:versionName="0.5.2"
    package="com.liwyd.termru">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="37"/>
  <uses-permission android:name="android.permission.INTERNET"/>
  <permission android:name="com.liwyd.termru.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" android:protectionLevel="signature"/>
  <uses-permission android:name="com.liwyd.termru.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"/>
  <application android:allowBackup="false" android:usesCleartextTraffic="true">
    <activity android:name="com.liwyd.termru.MainActivity" android:exported="true"/>
  </application>
</manifest>
"""


def elf(align: int) -> bytes:
    header = bytearray(64)
    header[:4] = b"\x7fELF"
    header[4], header[5] = 2, 1
    struct.pack_into("<Q", header, 0x20, 64)
    struct.pack_into("<HH", header, 0x36, 56, 2)
    segments = bytearray()
    for kind, value in ((6, 8), (1, align)):  # PT_PHDR is not checked, PT_LOAD is
        segment = bytearray(56)
        struct.pack_into("<I", segment, 0, kind)
        struct.pack_into("<Q", segment, 48, value)
        segments += segment
    return bytes(header + segments)


class ManifestTests(unittest.TestCase):
    def test_the_play_edition_passes(self):
        self.assertEqual(play.manifest_problems(MANIFEST, WANT), [])

    def test_the_self_updating_edition_is_rejected(self):
        updating = MANIFEST.replace(
            '<uses-permission android:name="android.permission.INTERNET"/>',
            '<uses-permission android:name="android.permission.INTERNET"/>\n'
            '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/>',
        )
        problems = play.manifest_problems(updating, WANT)
        self.assertTrue(any("REQUEST_INSTALL_PACKAGES" in problem for problem in problems))
        self.assertTrue(any("installation" in problem for problem in problems))

    def test_a_wrong_version_target_or_debug_flag_is_rejected(self):
        self.assertTrue(play.manifest_problems(MANIFEST.replace('"5002"', '"5001"'), WANT))
        self.assertTrue(play.manifest_problems(MANIFEST.replace('"37"', '"34"'), WANT))
        self.assertTrue(
            play.manifest_problems(MANIFEST.replace("<application ", '<application android:debuggable="true" '), WANT)
        )
        self.assertTrue(play.manifest_problems(MANIFEST.replace('allowBackup="false"', 'allowBackup="true"'), WANT))
        self.assertTrue(
            play.manifest_problems(MANIFEST.replace('usesCleartextTraffic="true"', 'usesCleartextTraffic="false"'), WANT)
        )

    def test_an_unknown_permission_is_reported(self):
        extra = MANIFEST.replace("</manifest>", '<uses-permission android:name="android.permission.CAMERA"/></manifest>')
        self.assertIn("unexpected permission android.permission.CAMERA", play.manifest_problems(extra, WANT))

    def test_the_version_follows_the_manifest_of_the_release(self):
        self.assertEqual(
            play.expected({"version": "0.5.2-rc.1", "identifier": "com.liwyd.termru"}),
            {"package": "com.liwyd.termru", "versionCode": "5002", "versionName": "0.5.2-rc.1"},
        )


class BundleTests(unittest.TestCase):
    def bundle(self, abis, align=play.PAGE):
        path = Path(tempfile.mkdtemp()) / "app.aab"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("META-INF/MANIFEST.MF", "Manifest-Version: 1.0\n")
            for abi in abis:
                archive.writestr(f"base/lib/{abi}/libtermru_desktop_lib.so", elf(align))
            for name, source in play.LICENSES.items():
                archive.writestr(f"base/assets/licenses/{name}", (ROOT / source).read_bytes())
        return path

    def test_both_abis_aligned_and_licensed_pass(self):
        config = '{"uncompressNativeLibraries": {"enabled": true}}'
        self.assertEqual(play.bundle_problems(self.bundle(["arm64-v8a", "x86_64"]), config, ROOT), [])

    def test_another_abi_set_is_rejected(self):
        problems = play.bundle_problems(self.bundle(["arm64-v8a"]), "{}", ROOT)
        self.assertTrue(any("native code" in problem for problem in problems))

    def test_four_kilobyte_alignment_and_compressed_libraries_are_rejected(self):
        config = '{"uncompressNativeLibraries": {"enabled": false}}'
        problems = play.bundle_problems(self.bundle(["arm64-v8a", "x86_64"], align=4096), config, ROOT)
        self.assertTrue(any("16 KB" in problem for problem in problems))
        self.assertTrue(any("compressed" in problem for problem in problems))


if __name__ == "__main__":
    unittest.main()
