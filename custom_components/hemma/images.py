"""Room image listing and upload for the Hemma panel."""

from __future__ import annotations

import logging
import base64
import hashlib
import io
import os
import re
import tempfile
import xml.etree.ElementTree as ET
from urllib.parse import unquote
from typing import Any

from aiohttp import web
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)

ROOMS_DIR = "hemma/rooms"
ICONS_DIR = "www/hemma/icons"
PUBLIC_BASE = "/hemma_assets/rooms"
SHIPPED_BASE = "/hemma_assets/rooms"
SHIPPED_ROOMS = os.path.join(os.path.dirname(__file__), "assets", "rooms")

EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp")
NIGHT_SUFFIX = "-night"
MAX_BYTES = 12 * 1024 * 1024
SAFE_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")


def _rooms_dir(hass: HomeAssistant) -> str:
    return hass.config.path(ROOMS_DIR)


def _scan(path: str, shipped: str | None = None) -> list[dict[str, Any]]:
    from .assets import _is_retired

    found: dict[str, dict[str, str]] = {}
    for folder, public in ((shipped, SHIPPED_BASE), (path, PUBLIC_BASE)):
        if not folder or not os.path.isdir(folder):
            continue
        for entry in sorted(os.listdir(folder)):
            full = os.path.join(folder, entry)
            if not os.path.isfile(full):
                continue
            stem, ext = os.path.splitext(entry)
            if ext.lower() not in EXTENSIONS:
                continue
            # An older install's copy of a demo photo Hemma has since replaced.
            if folder == path and _is_retired(full):
                continue
            night = stem.endswith(NIGHT_SUFFIX)
            base = stem[: -len(NIGHT_SUFFIX)] if night else stem
            slot = found.setdefault(base, {})
            slot["night" if night else "day"] = f"{public}/{entry}"
    return [
        {"name": name, "day": urls.get("day"), "night": urls.get("night")}
        for name, urls in sorted(found.items())
    ]


def _svg_names(directory: str) -> set[str]:
    if not os.path.isdir(directory):
        return set()
    return {
        n[:-4] for n in os.listdir(directory)
        if n.lower().endswith(".svg") and re.fullmatch(r"[a-z0-9_-]+", n[:-4])
    }


def _scan_icons(directory: str, shipped: str) -> list[str]:
    # Older installs copied Hemma's own icons into www/hemma; only the ones Hemma doesn't ship are the user's.
    return sorted(_svg_names(directory) - _svg_names(shipped))


SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
SVG_TAGS = frozenset("""svg g path rect circle ellipse line polyline polygon defs
linearGradient radialGradient stop clipPath mask title desc style use symbol image
text tspan textPath pattern marker switch filter feBlend feColorMatrix
feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap
feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur
feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting
feSpotLight feTile feTurbulence""".split())
SVG_ATTRS = frozenset("""viewBox version preserveAspectRatio width height x y x1 x2 y1 y2
cx cy r rx ry d points fill fill-rule fill-opacity stroke stroke-width stroke-linecap
stroke-linejoin stroke-miterlimit stroke-opacity stroke-dasharray stroke-dashoffset
opacity transform transform-origin id class clip-path clip-rule mask offset stop-color
stop-opacity gradientUnits gradientTransform spreadMethod fx fy fr color display
visibility overflow vector-effect paint-order font-family font-size font-style font-weight
font-stretch text-anchor dominant-baseline alignment-baseline letter-spacing word-spacing
dx dy rotate textLength lengthAdjust startOffset method spacing patternUnits
patternContentUnits patternTransform markerUnits markerWidth markerHeight refX refY
orient marker-start marker-mid marker-end filter filterUnits primitiveUnits in in2
result mode type values operator k1 k2 k3 k4 stdDeviation edgeMode kernelMatrix
divisor bias order targetX targetY preserveAlpha scale xChannelSelector yChannelSelector
surfaceScale diffuseConstant specularConstant specularExponent limitingConeAngle
azimuth elevation pointsAtX pointsAtY pointsAtZ flood-color flood-opacity lighting-color
baseFrequency numOctaves seed stitchTiles radius slope intercept amplitude exponent
tableValues enable-background color-interpolation color-interpolation-filters""".split())
SVG_CSS = frozenset(name.lower() for name in SVG_ATTRS) - {"id", "class", "in", "in2", "result", "type"}
LOCAL_REF = re.compile(r"#[a-zA-Z0-9_.:-]+\Z")
CSS_FUNCTIONS = frozenset("""rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix
calc min max clamp var matrix matrix3d translate translatex translatey translate3d
scale scalex scaley scale3d rotate rotatex rotatey rotatez skew skewx skewy""".split())


def _safe_css(tokens) -> bool:
    """Inspect parsed CSS so escapes cannot disguise imports or external URLs."""
    for token in tokens:
        if token.type == "url":
            if not LOCAL_REF.fullmatch(token.value):
                return False
        elif token.type == "function":
            if token.lower_name == "url":
                args = [t for t in token.arguments if t.type not in ("whitespace", "comment")]
                if len(args) != 1 or args[0].type != "string" or not LOCAL_REF.fullmatch(args[0].value):
                    return False
            elif token.lower_name not in CSS_FUNCTIONS or not _safe_css(token.arguments):
                return False
        elif token.type in ("error", "at-keyword"):
            return False
        elif hasattr(token, "content") and not _safe_css(token.content):
            return False
    return True


def _svg_declarations(value) -> str:
    import tinycss2

    result = []
    for decl in tinycss2.parse_declaration_list(value, skip_comments=True, skip_whitespace=True):
        if decl.type != "declaration" or (decl.lower_name not in SVG_CSS and not decl.name.startswith("--")):
            continue
        if _safe_css(decl.value):
            result.append(tinycss2.serialize([decl]))
    return "".join(result)


def _svg_stylesheet(value: str) -> str:
    import tinycss2

    result = []
    for rule in tinycss2.parse_stylesheet(value, skip_comments=True, skip_whitespace=True):
        # Exported class rules are retained. Imports, fonts, and animations are omitted.
        if rule.type == "qualified-rule" and _safe_css(rule.prelude):
            declarations = _svg_declarations(rule.content)
            if declarations:
                result.append(tinycss2.serialize(rule.prelude) + "{" + declarations + "}")
    return "".join(result)


def _normalize_svg(payload: bytes) -> bytes:
    from defusedxml.ElementTree import fromstring
    from defusedxml.common import DefusedXmlException
    import tinycss2

    try:
        # A normal SVG doctype is fine; entities and external XML resources are not.
        root = fromstring(payload, forbid_dtd=False, forbid_entities=True, forbid_external=True)
    except (ET.ParseError, LookupError, UnicodeError, DefusedXmlException) as err:
        raise ValueError("invalid SVG file or unsafe XML entities") from err
    if root.tag not in ("svg", f"{{{SVG_NS}}}svg"):
        raise ValueError("file must contain an SVG root")

    def clean(node) -> None:
        local = node.tag.removeprefix(f"{{{SVG_NS}}}")
        attrs = {}
        for key, value in node.attrib.items():
            if key in ("href", f"{{{XLINK_NS}}}href"):
                if LOCAL_REF.fullmatch(value) or (local in ("image", "feImage") and re.fullmatch(r"data:image/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+", value, re.I)):
                    attrs[key] = value
            elif key == "style":
                attrs[key] = _svg_declarations(value)
            elif key == "{http://www.w3.org/XML/1998/namespace}space" and value in ("default", "preserve"):
                attrs[key] = value
            elif key in SVG_ATTRS and _safe_css(tinycss2.parse_component_value_list(value)):
                attrs[key] = value
        node.attrib.clear()
        node.attrib.update(attrs)
        if local == "style":
            node.text = _svg_stylesheet(node.text or "")
        for child in list(node):
            if child.tag.removeprefix(f"{{{SVG_NS}}}") not in SVG_TAGS:
                node.remove(child)
            else:
                clean(child)

    clean(root)
    drawing = {"path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "use", "text", "image"}
    if not any(n.tag.removeprefix(f"{{{SVG_NS}}}") in drawing for n in root.iter()):
        raise ValueError("SVG contains no supported artwork")
    ET.register_namespace("", SVG_NS)
    ET.register_namespace("xlink", XLINK_NS)
    if root.tag == "svg":
        root.set("xmlns", SVG_NS)
    return ET.tostring(root, encoding="utf-8")


def _normalize_icon(payload: bytes, filename: str) -> bytes:
    """Keep uploaded icons passive and self-contained, always served as SVG."""
    if os.path.splitext(filename)[1].lower() == ".svg":
        return _normalize_svg(payload)
    if os.path.splitext(filename)[1].lower() not in (".png", ".jpg", ".jpeg", ".webp"):
        raise ValueError("choose an SVG, PNG, JPEG or WebP file")
    from PIL import Image, UnidentifiedImageError

    try:
        with Image.open(io.BytesIO(payload)) as image:
            if image.width * image.height > 16_000_000:
                raise ValueError("icon dimensions are too large")
            image = image.convert("RGBA")
            image.thumbnail((512, 512))
            out = io.BytesIO()
            image.save(out, format="PNG")
            data = base64.b64encode(out.getvalue()).decode("ascii")
            return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {image.width} {image.height}">'
                    f'<image width="{image.width}" height="{image.height}" href="data:image/png;base64,{data}"/></svg>').encode()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as err:
        raise ValueError("invalid image file") from err


class HemmaIconsView(HomeAssistantView):
    """The user's own icons in www/hemma/icons, served beside the shipped ones at /hemma_assets/icons."""

    url = "/api/hemma/icons"
    name = "api:hemma:icons"
    requires_auth = True

    async def get(self, request: web.Request) -> web.Response:
        hass: HomeAssistant = request.app["hass"]
        icons = await hass.async_add_executor_job(
            _scan_icons, hass.config.path(ICONS_DIR), os.path.join(os.path.dirname(__file__), "assets", "icons"))
        return self.json({"icons": icons})

    async def post(self, request: web.Request) -> web.Response:
        if not request["hass_user"].is_admin:
            return self.json_message("admin required", 403)
        hass: HomeAssistant = request.app["hass"]
        try:
            reader = await request.multipart()
            payload = bytearray()
            filename = ""
            while (part := await reader.next()) is not None:
                if part.name != "file" or filename:
                    return self.json_message("expected one icon file", 400)
                filename = os.path.basename(unquote(part.filename or "icon.svg").replace("\\", "/"))
                while chunk := await part.read_chunk():
                    payload.extend(chunk)
            if not payload:
                return self.json_message("no file received", 400)
        except (ValueError, AssertionError):
            return self.json_message("expected multipart body", 400)

        def _write() -> str:
            data = _normalize_icon(bytes(payload), filename)
            stem = re.sub(r"[^a-z0-9-]+", "-", os.path.splitext(os.path.basename(filename))[0].lower()).strip("-")[:40] or "icon"
            name = f"custom-{stem}-{hashlib.sha256(data).hexdigest()[:12]}"
            directory = hass.config.path(ICONS_DIR)
            os.makedirs(directory, exist_ok=True)
            # Atomic replacement also makes retrying the same upload safe.
            fd, temporary = tempfile.mkstemp(dir=directory, suffix=".tmp")
            try:
                with os.fdopen(fd, "wb") as handle:
                    handle.write(data)
                os.replace(temporary, os.path.join(directory, name + ".svg"))
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
            return name

        try:
            name = await hass.async_add_executor_job(_write)
        except ValueError as err:
            return self.json_message(str(err), 400)
        except OSError:
            _LOGGER.exception("Hemma icon upload failed")
            return self.json_message("could not save icon", 500)
        return self.json({"name": name, "url": f"/hemma_assets/icons/{name}.svg"})


class HemmaImagesView(HomeAssistantView):
    """List and upload room images."""

    url = "/api/hemma/images"
    name = "api:hemma:images"
    requires_auth = True

    async def get(self, request: web.Request) -> web.Response:
        hass: HomeAssistant = request.app["hass"]
        images = await hass.async_add_executor_job(_scan, _rooms_dir(hass), SHIPPED_ROOMS)
        return self.json({"images": images, "directory": ROOMS_DIR})

    async def post(self, request: web.Request) -> web.Response:
        if not request["hass_user"].is_admin:
            return self.json_message("admin required", web.HTTPUnauthorized.status_code)

        hass: HomeAssistant = request.app["hass"]

        try:
            reader = await request.multipart()
        except Exception:  # noqa: BLE001
            return self.json_message("expected multipart body", 400)

        name: str | None = None
        variant = "day"
        payload: bytes | None = None
        filename = ""

        while True:
            part = await reader.next()
            if part is None:
                break
            if part.name == "name":
                name = (await part.text()).strip().lower()
            elif part.name == "variant":
                variant = (await part.text()).strip().lower()
            elif part.name == "file":
                filename = part.filename or ""
                payload = await part.read(decode=False)

        if not name or not SAFE_NAME.match(name):
            return self.json_message("name must be lowercase letters, digits and hyphens", 400)
        if name.endswith(NIGHT_SUFFIX):
            return self.json_message(f"name must not end in {NIGHT_SUFFIX}", 400)
        if variant not in ("day", "night"):
            return self.json_message("variant must be day or night", 400)
        if not payload:
            return self.json_message("no file received", 400)
        if len(payload) > MAX_BYTES:
            return self.json_message(f"file larger than {MAX_BYTES // (1024 * 1024)} MB", 400)

        ext = os.path.splitext(filename)[1].lower()
        if ext == ".jpeg":
            ext = ".jpg"
        if ext not in EXTENSIONS:
            return self.json_message("file must be .jpg, .png or .webp", 400)

        stem = name + (NIGHT_SUFFIX if variant == "night" else "")
        directory = _rooms_dir(hass)

        def _write() -> str:
            os.makedirs(directory, exist_ok=True)
            # A name can already exist under a different extension.
            for old in EXTENSIONS:
                stale = os.path.join(directory, stem + old)
                if old != ext and os.path.isfile(stale):
                    os.remove(stale)
            target = os.path.join(directory, stem + ext)
            with open(target, "wb") as handle:
                handle.write(payload)
            return target

        try:
            target = await hass.async_add_executor_job(_write)
        except OSError as err:
            _LOGGER.error("Hemma image upload failed: %s", err)
            return self.json_message(f"could not write file: {err}", 500)

        _LOGGER.debug("Hemma wrote %s (%d bytes)", target, len(payload))
        images = await hass.async_add_executor_job(_scan, directory, SHIPPED_ROOMS)
        return self.json({"name": name, "variant": variant, "images": images})
