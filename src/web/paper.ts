/** The sheets as a PDF, for browsers that shrink a printed page. Safari on the iPhone keeps wide margins, so a 40 mm circle would come out at 35 mm. */

/** A4 at 400 dots per inch. More than 16 million dots is too much for an iPhone. */
const WIDTH = 3307, HEIGHT = 4677, POINTS = [595.276, 841.89] as const, PER_MM = WIDTH / 210;
export const shrinksPages = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
/** Pictures of other servers cannot be put into a file, browsers do not allow it. */
export const isForeign = (src: string) => new URL(src, location.href).origin !== location.origin;

/** Copies a sheet just as the page shows it, so both always look the same. */
function paint(sheet: HTMLElement): HTMLCanvasElement {
  const canvas = Object.assign(document.createElement("canvas"), { width: WIDTH, height: HEIGHT }), pen = canvas.getContext("2d")!, page = sheet.getBoundingClientRect(), shown = WIDTH / page.width, css = WIDTH / sheet.offsetWidth;
  const place = (rect: DOMRect) => ({ x: (rect.left - page.left) * shown, y: (rect.top - page.top) * shown, w: rect.width * shown, h: rect.height * shown });
  pen.fillStyle = "#fff"; pen.fillRect(0, 0, WIDTH, HEIGHT);
  for (const sticker of sheet.children) {
    const { x, y, w, h } = place(sticker.getBoundingClientRect()), round = getComputedStyle(sticker).borderTopLeftRadius, radius = round.endsWith("%") ? w / 2 : parseFloat(round) * css;
    const edge = (inset: number) => { pen.beginPath(); pen.roundRect(x + inset, y + inset, w - 2 * inset, h - 2 * inset, radius - inset); };
    pen.save(); edge(0); pen.clip();
    for (const image of sticker.querySelectorAll("img")) {
      if (!image.naturalWidth) continue;
      const to = place(image.getBoundingClientRect()), zoom = Math.max(to.w / image.naturalWidth, to.h / image.naturalHeight), sw = to.w / zoom, sh = to.h / zoom;
      pen.drawImage(image, (image.naturalWidth - sw) / 2, (image.naturalHeight - sh) / 2, sw, sh, to.x, to.y, to.w, to.h);
    }
    pen.fillStyle = "#111"; pen.textBaseline = "alphabetic";
    const texts = document.createTreeWalker(sticker, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const style = getComputedStyle(node.parentElement!);
      pen.font = `${style.fontWeight} ${parseFloat(style.fontSize) * css}px ${style.fontFamily}`;
      const write = (from: number, to: number) => {
        range.setStart(node!, from); range.setEnd(node!, to);
        const rects = range.getClientRects();
        // A long word that was broken is written letter by letter.
        if (rects.length > 1 && to - from > 1) { for (let i = from; i < to; i++) write(i, i + 1); return; }
        if (!rects[0]) return;
        const at = place(rects[0]), text = node!.textContent!.slice(from, to), { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = pen.measureText(text);
        pen.fillText(text, at.x, at.y + (at.h - up - down) / 2 + up);
      };
      for (const word of node.textContent!.matchAll(/\S+/g)) write(word.index, word.index + word[0].length);
    }
    pen.restore();
    pen.lineWidth = 0.25 * PER_MM; pen.strokeStyle = "#000"; edge(pen.lineWidth / 2); pen.stroke();
  }
  return canvas;
}

/** The smallest PDF there is: one JPEG for each A4 page. */
export function pdfOf(pages: Uint8Array<ArrayBuffer>[], width = WIDTH, height = HEIGHT): Blob {
  const parts: (string | Uint8Array<ArrayBuffer>)[] = [], starts: number[] = [], [w, h] = POINTS;
  let size = 0;
  const add = (part: string | Uint8Array<ArrayBuffer>) => { parts.push(part); size += part.length; }, object = (head: string, data?: string | Uint8Array<ArrayBuffer>) => { starts.push(size); add(`${starts.length} 0 obj\n${head}\n`); if (data !== undefined) { add("stream\n"); add(data); add("\nendstream\n"); } add("endobj\n"); };
  add("%PDF-1.4\n");
  // "None" keeps a print dialog from scaling the page where it listens to that.
  object("<</Type/Catalog/Pages 2 0 R/ViewerPreferences<</PrintScaling/None>>>>");
  object(`<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}]>>`);
  pages.forEach((jpeg, i) => {
    const n = 3 + i * 3, draw = `q ${w} 0 0 ${h} 0 0 cm /P Do Q`;
    object(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Resources<</XObject<</P ${n + 1} 0 R>>>>/Contents ${n + 2} 0 R>>`);
    object(`<</Type/XObject/Subtype/Image/Width ${width}/Height ${height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpeg.length}>>`, jpeg);
    object(`<</Length ${draw.length}>>`, draw);
  });
  const at = size;
  add(`xref\n0 ${starts.length + 1}\n0000000000 65535 f \n${starts.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${starts.length + 1}/Root 1 0 R>>\nstartxref\n${at}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

export async function sheetsAsPdf(sheets: Iterable<HTMLElement>): Promise<Blob> {
  // A font that never arrives must not hold up the sheet. The page itself shows the next best one then, and so does the copy.
  await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 3000))]);
  const pages: Uint8Array<ArrayBuffer>[] = [];
  for (const sheet of sheets) {
    const canvas = paint(sheet), blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.93));
    // Gives the memory back at once, an iPhone has little of it for pages.
    canvas.width = canvas.height = 0;
    if (!blob) throw new Error("The sheet could not be drawn");
    pages.push(new Uint8Array(await blob.arrayBuffer()));
  }
  return pdfOf(pages);
}
