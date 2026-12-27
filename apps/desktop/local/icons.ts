import { Resvg } from "@resvg/resvg-js";
import { Data } from "resedit";

// The two round strokes from design/v5/第一批.html, in its 24-unit viewBox.
export function raster(size: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">
    <defs>
      <linearGradient id="blue" x1="0" x2="0.25" y1="0" y2="1">
        <stop stop-color="#318aff"/><stop offset="1" stop-color="#0758c6"/>
      </linearGradient>
    </defs>
    <rect x="2" y="2.2" width="20" height="20" rx="4.7" fill="#06499f"/>
    <rect x="2" y="2" width="20" height="20" rx="4.7" fill="url(#blue)"/>
    <path d="M12 5.500a6.500 6.500 0 1 0 6.500 6.500M12 9a3 3 0 1 0 3 3"
      fill="none" stroke="white" stroke-width="1.85" stroke-linecap="round"/>
  </svg>`;
  return new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng();
}
function chunk(id: string, image: Buffer) {
  const header = Buffer.alloc(8);
  header.write(id, 0, 4, "ascii");
  header.writeUInt32BE(image.length + 8, 4);
  return Buffer.concat([header, image]);
}
export function icons() {
  const sizes: Record<string, number> = {
    icp4: 16,
    icp5: 32,
    icp6: 64,
    ic07: 128,
    ic08: 256,
    ic09: 512,
    ic10: 1024,
    ic11: 32,
    ic12: 64,
    ic13: 256,
    ic14: 512,
  };
  const entries = Object.entries(sizes).map(([id, size]) => chunk(id, raster(size)));
  const ico = new Data.IconFile();
  for (const size of [16, 20, 24, 32, 40, 48, 64, 128, 256])
    ico.icons.push({ data: Data.RawIconItem.from(raster(size), size, size, 32) });
  return { icns: chunk("icns", Buffer.concat(entries)), ico: Buffer.from(ico.generate()) };
}
