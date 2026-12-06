// unpdf ships ESM-only types behind "exports", which this project's `moduleResolution: node` cannot see.
declare module 'unpdf' {
  export interface PdfDocument {
    destroy(): Promise<void>;
  }
  export function getDocumentProxy(data: Uint8Array, options?: { verbosity?: number }): Promise<PdfDocument>;
  export function extractText(doc: PdfDocument, options: { mergePages: true }): Promise<{ totalPages: number; text: string }>;
}
