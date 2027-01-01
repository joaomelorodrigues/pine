// Dedicated module worker entry for pdfjs-dist so Vite emits a single `.js` worker asset
// (served with `text/javascript` on Electron, Capacitor Android/iOS, Preview, and Cloudflare),
// used both as a real Web Worker and as pdfjs's automatic fake-worker fallback in opaque-origin iframes.
export * from "pdfjs-dist/legacy/build/pdf.worker.min.mjs";
