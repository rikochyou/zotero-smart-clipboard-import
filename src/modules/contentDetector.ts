export type ClipContentType = "doi" | "url" | "bibtex" | "text";

const DOI_PATTERN = /\b10\.\d{4,}\/[-._;()/:A-Za-z0-9]+/;
const URL_PATTERN = /^https?:\/\/\S+$/;
const BIBTEX_PREFIXES = [
  "@article{",
  "@book{",
  "@inproceedings{",
  "@incollection{",
  "@phdthesis{",
  "@mastersthesis{",
  "@techreport{",
  "@misc{",
  "@unpublished{",
  "@inbook{",
  "@proceedings{",
  "@manual{",
];

export function detectType(text: string): ClipContentType {
  const trimmed = text.trim();

  const doiMatch = trimmed.match(DOI_PATTERN);
  if (doiMatch && doiMatch[0] === trimmed) {
    return "doi";
  }

  if (URL_PATTERN.test(trimmed)) {
    return "url";
  }

  const lowerStart = trimmed.toLowerCase();
  for (const prefix of BIBTEX_PREFIXES) {
    if (lowerStart.startsWith(prefix)) {
      return "bibtex";
    }
  }

  return "text";
}

export function extractDOI(text: string): string | null {
  const match = text.trim().match(DOI_PATTERN);
  return match ? match[0] : null;
}
