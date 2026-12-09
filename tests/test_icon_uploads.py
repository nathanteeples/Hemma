"""Run with Home Assistant's Python: python -m unittest discover -s tests -v."""
import asyncio
import importlib.util
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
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

    def test_unsafe_and_invalid_svg_rejected(self):
        for svg in [b'<svg><script>alert(1)</script></svg>', b'<svg onload="alert(1)"/>', b'<svg><image href="https://example.com/a"/></svg>', b'<svg><path fill="url(https://example.com/a)"/></svg>', b'<!DOCTYPE svg [<!ENTITY x "x">]><svg/>', b'<html/>', b'<svg>']:
            with self.subTest(svg=svg), self.assertRaises(ValueError):
                images._normalize_icon(svg, "icon.svg")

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

    async def test_oversize_upload_is_bounded(self):
        with patch.object(images, "MAX_ICON_BYTES", 8):
            self.assertEqual((await self.upload(b"123456789")).status, 400)


if __name__ == "__main__":
    unittest.main()
