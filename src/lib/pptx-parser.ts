import JSZip from "jszip";

export interface ParsedSlide {
  slideNumber: number;
  text: string;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10))
    );
}

/**
 * Extracts readable text from a PowerPoint slide XML string while preserving
 * paragraph breaks and table-cell boundaries.
 */
function extractTextFromSlideXml(xml: string): string {
  const withStructure = xml
    .replace(/<\/a:p>/g, "\n")
    .replace(/<\/a:tr>/g, "\n")
    .replace(/<\/a:tc>/g, " | ")
    .replace(/<a:br\s*\/>/g, "\n");

  const textRuns: string[] = [];
  const matches = withStructure.matchAll(
    /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|(\n| \| )/g
  );

  for (const match of matches) {
    if (match[1] !== undefined) {
      textRuns.push(decodeXmlEntities(match[1]));
    } else if (match[2] !== undefined) {
      textRuns.push(match[2]);
    }
  }

  return textRuns
    .join("")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").replace(/^\|\s*|\s*\|$/g, "").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/**
 * Unpacks a .pptx archive via JSZip in browser or Node.js and decompresses
 * all ppt/slides/slideN.xml entries in parallel using Promise.all.
 */
export async function parsePptxSlides(
  data: ArrayBuffer | Uint8Array | Buffer
): Promise<ParsedSlide[]> {
  const zip = await JSZip.loadAsync(data);
  const slideEntries: Array<{ slideNumber: number; path: string }> = [];

  zip.forEach((relativePath) => {
    const match = relativePath.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (match) {
      slideEntries.push({
        slideNumber: parseInt(match[1], 10),
        path: relativePath,
      });
    }
  });

  slideEntries.sort((a, b) => a.slideNumber - b.slideNumber);

  const slides = await Promise.all(
    slideEntries.map(async (entry): Promise<ParsedSlide | null> => {
      const file = zip.file(entry.path);
      if (!file) return null;
      const xml = await file.async("text");
      return {
        slideNumber: entry.slideNumber,
        text: extractTextFromSlideXml(xml),
      };
    })
  );

  return slides.filter((slide): slide is ParsedSlide => slide !== null);
}
