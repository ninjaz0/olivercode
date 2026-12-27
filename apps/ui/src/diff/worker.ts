import { compare } from "./compare.ts";
import type { DiffSource, WindowOptions } from "./display.ts";

export type Job = { source: DiffSource; view: WindowOptions; findOnly?: boolean };
self.onmessage = ({ data }: MessageEvent<Job>) => {
  if (data.findOnly) {
    const { before, after, search = "" } = data.source;
    const found = before?.toLowerCase().includes(search) || after?.toLowerCase().includes(search);
    self.postMessage({ matches: found ? 1 : 0, rows: [], page: 0, pages: 0, coarse: false });
  } else self.postMessage(compare(data.source, data.view));
};
