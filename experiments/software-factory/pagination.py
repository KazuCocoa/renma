def list_page(items, offset, limit):
    """Return a page in input order."""
    return items[offset : offset + limit]
