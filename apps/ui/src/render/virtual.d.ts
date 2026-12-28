declare module "virtual:pdf-resources" {
  const assets: Record<string, string>;
  export default assets;
}
declare module "pdfjs-dist/build/pdf.worker.mjs";
declare module "pdfjs-dist/build/pdf.renderer.mjs";
