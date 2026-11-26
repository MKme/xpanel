"""Local release checks for real firmware bytes and offline illustrated instructions."""
import hashlib
import json
from pathlib import Path
import re
import struct
import unittest

ROOT = Path(__file__).resolve().parents[1]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class ReleaseContractTests(unittest.TestCase):
    def test_firmware_identity_and_every_segment_preserve_saved_configuration(self):
        manifest = json.loads((ROOT / 'firmware/releases/manifest.json').read_text())
        inputs = [ROOT / name for name in ('platformio.ini', 'firmware/partitions.csv', 'firmware/scripts/build_identity.py')]
        for folder in ('firmware/src', 'firmware/include', 'firmware/lib'):
            inputs.extend(path for path in (ROOT / folder).rglob('*') if path.is_file() and path.name != 'build_identity.h')
        identity = hashlib.sha256()
        for path in sorted(inputs, key=lambda value: value.relative_to(ROOT).as_posix()):
            identity.update(path.relative_to(ROOT).as_posix().encode() + b'\0' + path.read_bytes() + b'\0')
        self.assertEqual(manifest['buildId'], identity.hexdigest()[:24], 'Firmware changed without rebuilding both distributed profiles')
        self.assertIn(manifest['buildId'], (ROOT / 'firmware/include/build_identity.h').read_text())
        self.assertEqual({board['id'] for board in manifest['boards']}, {'cyd-ili9341', 'cyd-st7789'})
        start = manifest['configurationRange']['offset']
        end = start + manifest['configurationRange']['size']
        self.assertTrue(manifest['configurationRange']['preserve'])
        for board in manifest['boards']:
            self.assertEqual(board['buildId'], manifest['buildId'])
            previous_end = 0
            for segment in sorted(board['segments'], key=lambda value: value['offset']):
                path = (ROOT / 'firmware/releases' / segment['path']).resolve()
                self.assertTrue(path.is_relative_to((ROOT / 'firmware/releases').resolve()))
                data = path.read_bytes()
                self.assertEqual(len(data), segment['size'])
                self.assertEqual(hashlib.sha256(data).hexdigest(), segment['sha256'])
                offset = segment['offset']
                self.assertGreaterEqual(offset, previous_end)
                self.assertLessEqual(offset + len(data), manifest['flashSize'])
                self.assertFalse(offset < end and offset + len(data) > start, 'Update would overwrite Wi-Fi, pairing or calibration')
                previous_end = offset + len(data)
            # First-install images contain no owner's provisioning data.
            merged = board['merged']
            data = (ROOT / 'firmware/releases' / merged['path']).read_bytes()
            self.assertEqual(hashlib.sha256(data).hexdigest(), merged['sha256'])
            self.assertEqual(data[start:end], b'\xff' * (end - start))

    def test_current_screenshots_are_real_referenced_bundled_images(self):
        folder = ROOT / 'docs/guide-assets/xpanel'
        manifest = json.loads((folder / 'screenshots.json').read_text())
        self.assertEqual(manifest['schema'], 'xpanel-screenshots.v1')
        images = manifest['images']
        self.assertTrue(images, 'Publication requires an authentic current screenshot inventory')
        seen = set()
        readme = (ROOT / 'README.md').read_text()
        guide = (ROOT / 'docs/xpanel.md').read_text()
        html = (ROOT / 'docs/xpanel.html').read_text()
        for entry in images:
            name = entry['file']
            self.assertNotIn(name, seen)
            seen.add(name)
            self.assertEqual(Path(name).name, name)
            path = folder / name
            self.assertEqual(sha(path), entry['sha256'])
            self.assertIn(entry['product'], ('XTOC', 'XCOM'))
            self.assertIn(entry['data'], ('training', 'physical-device'))
            self.assertTrue(entry['view'] and entry['method'] and entry['capturedAt'])
            self.assertNotRegex(entry['method'].lower(), r'imagegen|generated art|mockup')
            self.assertGreater(entry['width'], 200)
            self.assertGreater(entry['height'], 100)
            if path.suffix == '.png':
                self.assertEqual(path.read_bytes()[:8], b'\x89PNG\r\n\x1a\n')
                self.assertEqual(struct.unpack('>II', path.read_bytes()[16:24]), (entry['width'], entry['height']))
            self.assertTrue(name in readme or name in guide, 'Unreferenced current screenshot inventory entry')
            if name in guide:
                self.assertIn(name, html, 'Guide lacks its named full-size screenshot link')
        used = set(re.findall(r'!\[[^\]]*\]\([^)]*guide-assets/xpanel/([^)/]+\.(?:png|jpe?g))\)', readme + '\n' + guide))
        self.assertTrue(used)
        self.assertTrue(used <= seen, 'A public screenshot has no authentic capture provenance')
        self.assertNotRegex(html, r'<(?:script|link|img)[^>]+(?:src|href)=[\"\']https?://', 'Operator guide fetches a runtime asset from the internet')
        self.assertTrue((ROOT / 'docs/xpanel.pdf').read_bytes().startswith(b'%PDF-'))

    def test_original_and_installer_source_licenses_remain_available(self):
        self.assertIn('MIT License', (ROOT / 'LICENSE').read_text())
        self.assertTrue((ROOT / 'firmware/lib/TFT_eSPI/license.txt').is_file())
        readme = (ROOT / 'third_party/esptool/README.md').read_text()
        self.assertIn('1.11.1', readme)
        self.assertIn('GPL', readme)
        self.assertFalse((ROOT / '.github/workflows').exists(), 'This project uses local CI')


if __name__ == '__main__':
    unittest.main()
