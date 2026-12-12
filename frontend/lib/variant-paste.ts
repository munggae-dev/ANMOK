type VariantPair = { a: string; b: string };

function pair(a: string, b: string): VariantPair | null {
  return a.trim() && b.trim() ? { a: a.trim(), b: b.trim() } : null;
}

// A single letter in a sentence (e.g. "A new product") is not a marker.
function readLabel(line: string) {
  const text = line.trimStart();
  const match =
    /^(?:\[\s*([a-z])\s*\]|([a-z])\s*안(?=\s|[:：.\-–—]|$)|안\s*([a-z])\b)\s*[:：.\-–—]?\s*/i.exec(text) ??
    /^([a-z])\s*(?:[:：.]|[\-–—](?=\s|$))\s*/i.exec(text);
  if (!match) return null;
  return {
    key: (match[1] || match[2] || match[3]).toLowerCase(),
    content: text.slice(match[0].length),
  };
}

/** For the explicit two-variant paste dialog. Never guess which extra rows to discard. */
export function parseVariantPaste(value: string): VariantPair | null {
  let text = value.replace(/\r\n?/g, "\n");
  if (text.includes("\t")) {
    const cells = text.split("\t");
    if (cells.length !== 2 || cells.some(cell => !cell.trim() || cell.trim().includes("\n"))) return null;
    text = cells.map(cell => cell.trim()).join("\n");
  }

  text = text.trim();
  const lines = text.split("\n");
  const labels = lines.flatMap((line, index) => {
    const label = readLabel(line);
    return label ? [{ ...label, index }] : [];
  });
  if (labels.length) {
    if (labels.length !== 2 || labels[0].index !== 0) return null;
    const [first, second] = labels;
    const left = [first.content, ...lines.slice(1, second.index)].join("\n");
    const right = [second.content, ...lines.slice(second.index + 1)].join("\n");
    if (first.key === "a" && second.key === "b") return pair(left, right);
    if (first.key === "b" && second.key === "a") return pair(right, left);
    return null;
  }

  const blocks = text.split(/\n(?: *\n)+/);
  const parts = blocks.length === 1 ? lines : blocks;
  return parts.length === 2 ? pair(parts[0], parts[1]) : null;
}
