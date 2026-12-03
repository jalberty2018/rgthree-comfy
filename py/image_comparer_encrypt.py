"""Image Comparer with no plaintext server-side image files."""
import io

import numpy as np
from PIL import Image

from .image_comparer import RgthreeImageComparer
from .constants import get_name
from .encrypted_comparer_store import get_store
from . import encrypted_comparer_routes  # Register dedicated no-store routes.


class RgthreeImageComparerEncrypt(RgthreeImageComparer):
  NAME = get_name("Image Comparer Encrypt")
  DESCRIPTION = "Slide/click comparison with encrypted session previews. Keys stay in RAM; rerun after restart."
  RETURN_TYPES = ("IMAGE",)
  RETURN_NAMES = ("images",)
  OUTPUT_NODE = True

  def __init__(self):
    # Do not initialize PreviewImage/SaveImage's filesystem preview machinery.
    pass

  @classmethod
  def IS_CHANGED(cls, **kwargs):
    # Browser delivery IDs are deleted after receipt, so recreate them each run.
    return float("nan")

  def compare_images(self, image_a=None, image_b=None, filename_prefix="rgthree.compare.",
                     prompt=None, extra_pnginfo=None):
    ui = {"a_images": [], "b_images": []}
    store = get_store()
    created = []
    try:
      for group, images in (("a_images", image_a), ("b_images", image_b)):
        if images is None:
          continue
        for image in images:
          pixels = np.clip(image.detach().cpu().numpy() * 255.0, 0, 255).astype(np.uint8)
          if pixels.ndim == 3 and pixels.shape[-1] == 1:
            pixels = pixels[..., 0]
          buffer = io.BytesIO()
          Image.fromarray(pixels).save(buffer, format="PNG")
          token = store.put(buffer.getvalue(), output=True)
          created.append(token)
          ui[group].append({"encrypted_file": token})
    except BaseException:
      for token in created:
        try:
          store.delete(token)
        except OSError:
          pass
      raise
    return {"ui": ui, "result": (image_a if image_a is not None else image_b,)}
