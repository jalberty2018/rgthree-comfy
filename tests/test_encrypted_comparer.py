import asyncio
import importlib
import io
import math
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import torch
from PIL import Image
from cryptography.exceptions import InvalidTag


class ComparerTests(unittest.TestCase):
  @classmethod
  def setUpClass(cls):
    package = types.ModuleType("comparer_test")
    package.__path__ = [str(Path(__file__).parents[1] / "py")]
    class Preview:
      def __init__(self):
        raise AssertionError("Must not initialize plaintext preview saver")
      def save_images(self, *args):
        raise AssertionError("Must not save plaintext previews")
    cls.modules = patch.dict(sys.modules, {"comparer_test": package, "nodes": types.SimpleNamespace(PreviewImage=Preview)})
    cls.modules.start()
    cls.module = importlib.import_module("comparer_test.image_comparer_encrypt")
    cls.storage = importlib.import_module("comparer_test.encrypted_comparer_store")
    cls.routes = importlib.import_module("comparer_test.encrypted_comparer_routes")

  @classmethod
  def tearDownClass(cls):
    cls.modules.stop()

  def setUp(self):
    self.temp = tempfile.TemporaryDirectory()
    self.store = self.storage.EncryptedStore(self.temp.name)
    self.storage._store = self.store
    self.node = self.module.RgthreeImageComparerEncrypt()

  def tearDown(self):
    self.store.close()
    self.storage._store = None
    self.temp.cleanup()

  def test_batches_pixels_output_and_ciphertext_only(self):
    a = torch.ones(2, 8, 12, 3)
    b = torch.zeros(1, 5, 7, 4)
    result = self.node.compare_images(a, b)
    self.assertIs(result["result"][0], a)
    self.assertEqual(len(result["ui"]["a_images"]), 2)
    self.assertEqual(len(result["ui"]["b_images"]), 1)
    entry = result["ui"]["a_images"][0]
    data, mime = self.store.read(entry["encrypted_file"])
    image = Image.open(io.BytesIO(data))
    self.assertEqual(image.size, (12, 8))
    self.assertEqual(image.getpixel((0, 0)), (255, 255, 255))
    self.assertEqual(mime, "image/png")
    files = list(self.store.root.iterdir())
    self.assertEqual(len(files), 3)
    self.assertTrue(all(path.suffix == ".enc" and not path.read_bytes().startswith(b"\x89PNG") for path in files))
    self.assertTrue(math.isnan(self.node.IS_CHANGED()))

  def test_optional_inputs_and_grayscale(self):
    self.assertEqual(self.node.compare_images()["result"], (None,))
    b = torch.zeros(1, 3, 4, 1)
    result = self.node.compare_images(image_b=b)
    self.assertIs(result["result"][0], b)
    self.assertEqual(result["ui"]["a_images"], [])
    data = self.store.read(result["ui"]["b_images"][0]["encrypted_file"])[0]
    self.assertEqual(Image.open(io.BytesIO(data)).mode, "L")

  def test_tampering_expiry_and_restart(self):
    token = self.store.put(b"test", output=True)
    path = next(self.store.root.iterdir())
    data = path.read_bytes()
    path.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
    with self.assertRaises(InvalidTag):
      self.store.read(token)
    path.write_bytes(data)
    with patch.object(self.storage.time, "monotonic", return_value=float("inf")):
      self.store.expire()
    self.assertFalse(path.exists())
    token = self.store.put(b"test", output=True)
    self.store.entries.clear()
    with self.assertRaisesRegex(ValueError, "session restarted"):
      self.store.read(token)

  def test_failure_removes_partial_batch(self):
    put = self.store.put
    calls = 0
    def fail(*args, **kwargs):
      nonlocal calls
      calls += 1
      if calls == 2:
        raise OSError("disk full")
      return put(*args, **kwargs)
    with patch.object(self.store, "put", side_effect=fail):
      with self.assertRaises(OSError):
        self.node.compare_images(torch.ones(2, 2, 2, 3))
    self.assertEqual(self.store.entries, {})
    self.assertEqual(list(self.store.root.iterdir()), [])

  def test_http_no_cache_and_ack(self):
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
    async def run():
      result = self.node.compare_images(torch.ones(1, 2, 2, 3))
      token = result["ui"]["a_images"][0]["encrypted_file"]
      app = web.Application()
      app.router.add_get("/view", self.routes.view)
      app.router.add_post("/ack", self.routes.acknowledge)
      async with TestClient(TestServer(app)) as client:
        response = await client.get("/view", params={"file": token})
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers["Cache-Control"], "no-store, private")
        self.assertEqual(Image.open(io.BytesIO(await response.read())).size, (2, 2))
        response = await client.post("/ack", params={"file": token})
        self.assertEqual(response.status, 200)
        response = await client.get("/view", params={"file": token})
        self.assertEqual(response.status, 404)
        self.assertEqual(list(self.store.root.iterdir()), [])
    asyncio.run(run())


if __name__ == "__main__":
  unittest.main()
