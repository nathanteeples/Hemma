"""Run with Home Assistant's Python: python -m unittest discover -s tests -v."""
import asyncio
import importlib.util
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
import xml.etree.ElementTree as ET

from aiohttp import FormData, web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

spec = importlib.util.spec_from_file_location("hemma_images_test", Path(__file__).parents[1] / "custom_components/hemma/images.py")
images = importlib.util.module_from_spec(spec)
spec.loader.exec_module(images)


class IconFilesTest(unittest.TestCase):
    def test_svg_paths_and_local_gradients(self):
        root = ET.fromstring(images._normalize_icon(b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="a"><stop offset="0" stop-color="red"/></linearGradient></defs><path fill="url(#a)" d="M0 0h24v24z"/></svg>', "icon.svg"))
        self.assertEqual(root.attrib["viewBox"], "0 0 24 24")

    def test_invalid_svg_and_entities_rejected(self):
        for svg in [b'<!DOCTYPE svg [<!ENTITY x "x">]><svg><text>&x;</text></svg>', b'<html/>', b'<svg>', b'<svg><script>alert(1)</script></svg>']:
            with self.subTest(svg=svg), self.assertRaises(ValueError):
                images._normalize_icon(svg, "icon.svg")

    def test_bundled_svg_exports_with_doctypes_upload(self):
        icons = Path(__file__).parents[1] / "custom_components/hemma/assets/icons"
        for path in icons.glob("*.svg"):
            with self.subTest(icon=path.name):
                output = images._normalize_icon(path.read_bytes(), path.name)
                self.assertNotIn(b"<!DOCTYPE", output)
                self.assertEqual(ET.fromstring(output).tag, "{http://www.w3.org/2000/svg}svg")

    def test_editor_metadata_styles_and_symbol_references_preserved(self):
        svg = b'''<?xml version="1.0"?>
        <!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
        <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" version="1.1" viewBox="0 0 24 24" inkscape:version="1.4">
          <metadata><inkscape:details>editor data</inkscape:details></metadata>
          <style type="text/css">.cls-1 { fill: #fff; stroke-width: 1.5; }</style>
          <defs><symbol id="star"><path class="cls-1" style="fill:#fff;stroke:#000" d="M0 0h24v24z"/></symbol></defs>
          <use xlink:href="#star"/>
        </svg>'''
        output = images._normalize_icon(svg, "editor.svg")
        root = ET.fromstring(output)
        self.assertNotIn(b"metadata", output)
        self.assertNotIn(b"inkscape", output)
        self.assertIn(b"stroke-width: 1.5", output)
        self.assertEqual(root.find(".//{http://www.w3.org/2000/svg}use").get("{http://www.w3.org/1999/xlink}href"), "#star")
        self.assertIn(b"fill:#fff", output)

    def test_active_content_external_urls_and_css_escapes_stripped(self):
        svg = rb'''<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">
          <script>alert(1)</script><foreignObject><div>HTML</div></foreignObject>
          <style>@import "https://evil.test/a.css"; .a { fill: u\72l(https://evil.test/x); stroke: #fff; }</style>
          <path d="M0 0h24v24z" fill="url(https://evil.test/x)" style="fill: url('javascript:alert(1)');stroke: #fff"/>
          <use href="javascript:alert(1)"/>
        </svg>'''
        output = images._normalize_icon(svg, "unsafe.svg")
        for forbidden in (b"onload", b"script", b"foreignObject", b"https:", b"javascript:", b"@import"):
            self.assertNotIn(forbidden, output)
        self.assertIn(b"stroke", output)

    def test_raster_is_resized_self_contained_svg(self):
        buf = io.BytesIO()
        Image.new("RGBA", (1024, 512), (255, 0, 0, 0)).save(buf, "PNG")
        root = ET.fromstring(images._normalize_icon(buf.getvalue(), "icon.png"))
        self.assertEqual(root.attrib["viewBox"], "0 0 512 256")
        self.assertTrue(root[0].attrib["href"].startswith("data:image/png;base64,"))

    def test_invalid_raster_and_extension_rejected(self):
        for filename in ("a.png", "a.exe"):
            with self.assertRaises(ValueError):
                images._normalize_icon(b"invalid", filename)


class IconApiTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.admin = True
        async def executor(fn, *args):
            return await asyncio.to_thread(fn, *args)
        hass = SimpleNamespace(config=SimpleNamespace(path=lambda p: str(Path(self.directory.name) / p)), async_add_executor_job=executor)
        @web.middleware
        async def auth(request, handler):
            request["hass_user"] = SimpleNamespace(is_admin=self.admin)
            return await handler(request)
        app = web.Application(middlewares=[auth]); app["hass"] = hass
        view = images.HemmaIconsView()
        app.router.add_get("/api/hemma/icons", view.get)
        app.router.add_post("/api/hemma/icons", view.post)
        self.client = TestClient(TestServer(app)); await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close(); self.directory.cleanup()

    async def upload(self, payload=b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24z"/></svg>', filename="../../My Icon.svg"):
        form = FormData(); form.add_field("file", payload, filename=filename)
        return await self.client.post("/api/hemma/icons", data=form)

    async def test_upload_list_retry_and_persistent_content(self):
        response = await self.upload(); self.assertEqual(response.status, 200)
        data = await response.json()
        self.assertRegex(data["name"], r"^custom-my-icon-[a-f0-9]{12}$")
        listing = await (await self.client.get("/api/hemma/icons")).json()
        self.assertIn(data["name"], listing["icons"])
        saved = Path(self.directory.name) / images.ICONS_DIR / (data["name"] + ".svg")
        self.assertTrue(saved.is_file())
        retry = await (await self.upload()).json(); self.assertEqual(retry["name"], data["name"])
        changed = await (await self.upload(b'<svg><circle r="10"/></svg>')).json()
        self.assertNotEqual(changed["name"], data["name"])
        self.assertEqual(len(list(saved.parent.glob("*.svg"))), 2)
        self.assertEqual(list(saved.parent.glob("*.tmp")), [])

    async def test_non_admin_cannot_upload(self):
        self.admin = False
        self.assertEqual((await self.upload()).status, 403)

    async def test_invalid_and_empty_upload(self):
        for data in (b"", b"not svg", b'<svg onload="evil()"/>'):
            self.assertEqual((await self.upload(data)).status, 400)
        self.assertEqual((await self.client.post("/api/hemma/icons", data="bad")).status, 400)

    async def test_upload_above_previous_limit_is_accepted(self):
        payload = b'<svg xmlns="http://www.w3.org/2000/svg"><!--' + b'x' * (3 * 1024 * 1024) + b'--><path d="M0 0h24v24z"/></svg>'
        response = await self.upload(payload, "large.svg")
        self.assertEqual(response.status, 200)
        name = (await response.json())["name"]
        saved = Path(self.directory.name) / images.ICONS_DIR / (name + ".svg")
        self.assertTrue(saved.exists())

    async def test_svg_export_upload_preserves_styling(self):
        response = await self.upload(b'<svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:#fff}</style><path class="a" d="M0 0h24v24z"/></svg>', "style.svg")
        self.assertEqual(response.status, 200)
        name = (await response.json())["name"]
        saved = Path(self.directory.name) / images.ICONS_DIR / (name + ".svg")
        self.assertIn(b".a{fill:#fff;}", saved.read_bytes())


if __name__ == "__main__":
    unittest.main()
