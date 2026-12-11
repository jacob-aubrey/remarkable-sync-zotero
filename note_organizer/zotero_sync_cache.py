"""Disposable revision and file observations for automatic and manual sync."""

from dataclasses import asdict
import hashlib
import json
import re

from .remarkable_cloud import SYNC, CloudClient, CloudItem, atomic_write


class CachedCloud(CloudClient):
    def __init__(self, token, *, catalog_path, **kwargs):
        super().__init__(token, **kwargs)
        self.catalog_path = catalog_path
        self.account = hashlib.sha256(token.encode()).hexdigest()

    def root_revision(self):
        return json.loads(self.get(SYNC + "/v4/root"))["hash"]

    @property
    def catalog_revision(self):
        return self._catalog_hash

    def library(self):
        if not hasattr(self, "_catalog_hash"):
            self._catalog_hash, self._catalog_items = None, {}
            try:
                saved = json.loads(self.catalog_path.read_bytes())
                if saved["account"] == self.account and re.fullmatch(r"[a-f0-9]{64}", saved["root"]):
                    items = {row["id"]: CloudItem(**row) for row in saved["items"]}
                    self._catalog_hash, self._catalog_items = saved["root"], items
            except (OSError, ValueError, TypeError, KeyError):
                pass
        previous = self._catalog_hash
        items = super().library()
        if self._catalog_hash != previous:
            saved = {"account": self.account, "root": self._catalog_hash, "items": [asdict(item) for item in items]}
            try:
                atomic_write(self.catalog_path, json.dumps(saved).encode())
            except OSError:
                pass  # The in-memory catalog is still usable.
        return items


def catalog_revisions(items):
    return {item.id: [item.hash, item.parent, item.name, item.kind, item.deleted] for item in items}
