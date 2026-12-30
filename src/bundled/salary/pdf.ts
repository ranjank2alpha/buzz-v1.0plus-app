/** Fork (My Salary, design section 13): a small PDF writer. A4, the two
 * standard Helvetica fonts, text and rules: all a slip or statement needs,
 * so no package is added. Positions are points from the top left. */

// Glyph widths of characters 32 to 126, in thousandths of the font size
// (Adobe's Helvetica metrics).
const REGULAR = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222,
  500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584,
];
const BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584,
  584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333,
  278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278,
  556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556,
  500, 389, 280, 389, 584,
];

/** Windows-1252, less the few punctuation marks mapped to plain ones. */
function plain(text: string) {
  return text
    .replaceAll("₹", "Rs ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[^\x20-\x7e\xa1-\xff]/gu, "?");
}

export function textWidth(text: string, size: number, bold = false) {
  const widths = bold ? BOLD : REGULAR;
  let total = 0;
  for (const character of plain(text))
    total += widths[character.charCodeAt(0) - 32] ?? 611;
  return (total * size) / 1000;
}

/** `text` in lines no wider than `width`; a word too long is broken. */
export function wrap(text: string, width: number, size: number, bold = false) {
  const lines: string[] = [];
  let line = "";
  for (let word of plain(text).split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (textWidth(next, size, bold) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    while (textWidth(word, size, bold) > width && word.length > 1) {
      let end = word.length - 1;
      while (end > 1 && textWidth(word.slice(0, end), size, bold) > width)
        end--;
      lines.push(word.slice(0, end));
      word = word.slice(end);
    }
    line = word;
  }
  lines.push(line);
  return lines;
}

const literal = (text: string) =>
  `(${plain(text).replace(/[\\()]/g, (character) => `\\${character}`)})`;
const fixed = (value: number) => String(Math.round(value * 100) / 100);

export type TextOptions = Readonly<{
  size?: number;
  bold?: boolean;
  align?: "left" | "right";
  grey?: boolean;
}>;

export function createPdf({ landscape = false, title = "" } = {}) {
  const [width, height] = landscape ? [842, 595] : [595, 842];
  const pages: string[][] = [];
  let page: string[] = [];
  const addPage = () => {
    page = [];
    pages.push(page);
  };
  addPage();
  const text = (
    value: string,
    x: number,
    y: number,
    { size = 11, bold = false, align = "left", grey = false }: TextOptions = {},
  ) => {
    if (!value) return;
    const left = align === "right" ? x - textWidth(value, size, bold) : x;
    page.push(
      `BT ${grey ? "0.36 0.39 0.45" : "0.11 0.12 0.15"} rg /${bold ? "B" : "R"} ${size} Tf ${fixed(left)} ${fixed(height - y)} Td ${literal(value)} Tj ET`,
    );
  };
  return {
    width,
    height,
    addPage,
    text,
    rule(x1: number, x2: number, y: number, heavy = false) {
      page.push(
        `${heavy ? "0.11 0.12 0.15" : "0.85 0.87 0.9"} RG ${heavy ? 1 : 0.5} w ${fixed(x1)} ${fixed(height - y)} m ${fixed(x2)} ${fixed(height - y)} l S`,
      );
    },
    /** The file. Every page gets `footer` and its number, bottom right. */
    build(footer: string): Blob {
      const objects: string[] = [];
      const kids = pages.map((_, index) => `${5 + index * 2} 0 R`).join(" ");
      objects.push("<< /Type /Catalog /Pages 2 0 R >>");
      objects.push(
        `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /R 3 0 R /B 4 0 R >> >> >>`,
      );
      for (const font of ["Helvetica", "Helvetica-Bold"])
        objects.push(
          `<< /Type /Font /Subtype /Type1 /BaseFont /${font} /Encoding /WinAnsiEncoding >>`,
        );
      pages.forEach((content, index) => {
        page = content;
        text(footer, 40, height - 26, { size: 9, grey: true });
        text(`Page ${index + 1} of ${pages.length}`, width - 40, height - 26, {
          size: 9,
          grey: true,
          align: "right",
        });
        const stream = content.join("\n");
        objects.push(
          `<< /Type /Page /Parent 2 0 R /Contents ${6 + index * 2} 0 R >>`,
          `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        );
      });
      objects.push(`<< /Title ${literal(title)} /Producer (Buzz) >>`);
      let body = "%PDF-1.4\n";
      const offsets = objects.map((object, index) => {
        const at = body.length;
        body += `${index + 1} 0 obj\n${object}\nendobj\n`;
        return at;
      });
      const start = body.length;
      body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
        .map((at) => `${String(at).padStart(10, "0")} 00000 n \n`)
        .join("")}`;
      body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${start}\n%%EOF\n`;
      // One byte per character: `plain` leaves nothing above 0xff.
      return new Blob(
        [Uint8Array.from(body, (character) => character.charCodeAt(0))],
        { type: "application/pdf" },
      );
    },
  };
}
export type Pdf = ReturnType<typeof createPdf>;
