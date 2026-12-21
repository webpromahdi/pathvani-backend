import { PDFParse } from "pdf-parse";

const DATA_URL_PREFIX = /^data:application\/pdf;base64,/;

export class PDFService {
  static async extractText(pdfBase64: string): Promise<string> {
    const base64 = pdfBase64.replace(DATA_URL_PREFIX, "").replace(/\s/g, "");
    const parser = new PDFParse({ data: Buffer.from(base64, "base64") });

    try {
      const result = await parser.getText();
      const text = result.text.replace(/\s+/g, " ").trim();

      if (!text) {
        throw new Error(
          "No readable text found in this PDF. Please upload a text-based resume PDF."
        );
      }

      return text;
    } finally {
      await parser.destroy();
    }
  }
}
