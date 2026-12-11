import fitz  # pymupdf


def extract_text_from_pdf(pdf_path: str, max_chars: int = 30000) -> str:
    doc = fitz.open(pdf_path)
    parts = []
    total = 0

    for i, page in enumerate(doc):
        text = page.get_text()
        parts.append(f"--- Page {i + 1} ---\n{text}")
        total += len(text)
        if total >= max_chars:
            break

    doc.close()
    return "\n".join(parts)[:max_chars]
