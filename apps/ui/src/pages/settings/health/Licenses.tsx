import { useState } from "react";
import acp from "../../../../../../packages/agents/node_modules/@agentclientprotocol/sdk/LICENSE?raw";
import ciphers from "../../../../../../packages/contracts/node_modules/@noble/ciphers/LICENSE?raw";
import curves from "../../../../../../packages/contracts/node_modules/@noble/curves/LICENSE?raw";
import hashes from "../../../../../../packages/contracts/node_modules/@noble/hashes/LICENSE?raw";
import zod from "../../../../../../packages/contracts/node_modules/zod/LICENSE?raw";
import iconv from "../../../../../../packages/files/node_modules/iconv-lite/LICENSE?raw";
import ignore from "../../../../../../packages/snapshots/node_modules/ignore/LICENSE-MIT?raw";
import pinyin from "../../../../../../packages/speech/node_modules/pinyin-pro/LICENSE?raw";
import pty from "../../../../../../packages/terminal/node_modules/node-pty/LICENSE?raw";
import fflate from "../../../../../../packages/tools/node_modules/fflate/LICENSE?raw";
import electron from "../../../../../desktop/node_modules/electron/LICENSE?raw";
import socks from "../../../../../desktop/node_modules/socks/LICENSE?raw";
import virtual from "../../../../node_modules/@tanstack/react-virtual/LICENSE?raw";
import fit from "../../../../node_modules/@xterm/addon-fit/LICENSE?raw";
import xterm from "../../../../node_modules/@xterm/xterm/LICENSE?raw";
import mermaid from "../../../../node_modules/beautiful-mermaid/LICENSE?raw";
import decode from "../../../../node_modules/decode-named-character-reference/license?raw";
import diff from "../../../../node_modules/diff/LICENSE?raw";
import highlight from "../../../../node_modules/highlight.js/LICENSE?raw";
import katex from "../../../../node_modules/katex/LICENSE?raw";
import pdf from "../../../../node_modules/pdfjs-dist/LICENSE?raw";
import qr from "../../../../node_modules/qrcode.react/LICENSE?raw";
import react from "../../../../node_modules/react/LICENSE?raw";
import dom from "../../../../node_modules/react-dom/LICENSE?raw";
import markdown from "../../../../node_modules/react-markdown/license?raw";
import sanitize from "../../../../node_modules/rehype-sanitize/license?raw";
import gfm from "../../../../node_modules/remark-gfm/license?raw";
import parse from "../../../../node_modules/remark-parse/license?raw";
import sax from "../../../../node_modules/sax/LICENSE.md?raw";
import sql from "../../../../node_modules/sql.js/LICENSE?raw";
import unified from "../../../../node_modules/unified/license?raw";
import { Empty, IconButton } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { shared, words as w } from "../text.ts";
import "./health.css";

const licenses = [
  ["react", "MIT", react],
  ["@noble/ciphers", "MIT", ciphers],
  ["@noble/curves", "MIT", curves],
  ["@noble/hashes", "MIT", hashes],
  // The package points to src/third-party/qrcodegen, omitted from the distribution.
  // Its shipped module credits Project Nayuki under the standard MIT terms.
  [
    "qrcode.react",
    "ISC + MIT",
    `${qr}\nMIT License\n\nCopyright (c) Project Nayuki.\n\n${react.slice(react.indexOf("Permission is hereby granted"))}`,
  ],
  ["react-dom", "MIT", dom],
  ["react-markdown", "MIT", markdown],
  ["rehype-sanitize", "MIT", sanitize],
  ["remark-gfm", "MIT", gfm],
  ["@tanstack/react-virtual", "MIT", virtual],
  ["@xterm/xterm", "MIT", xterm],
  ["@xterm/addon-fit", "MIT", fit],
  ["diff", "BSD-3-Clause", diff],
  ["highlight.js", "BSD-3-Clause", highlight],
  ["zod", "MIT", zod],
  ["beautiful-mermaid", "MIT", mermaid],
  ["decode-named-character-reference", "MIT", decode],
  ["katex", "MIT", katex],
  ["pdfjs-dist", "Apache-2.0", pdf],
  ["remark-parse", "MIT", parse],
  ["sax", "BlueOak-1.0.0", sax],
  ["sql.js", "MIT", sql],
  ["unified", "MIT", unified],
  ["socks", "MIT", socks],
  ["electron", "MIT", electron],
  ["@agentclientprotocol/sdk", "Apache-2.0", acp],
  ["iconv-lite", "MIT", iconv],
  ["ignore", "MIT", ignore],
  ["pinyin-pro", "MIT", pinyin],
  ["node-pty", "MIT", pty],
  ["fflate", "MIT", fflate],
  // Its manifest specifies Apache-2.0 but ships no license file. The PDF
  // package carries the unmodified standard terms without a project notice.
  ["sherpa-onnx-node", "Apache-2.0", pdf],
] as const;
export function Licenses({ onClose, open }: { onClose: () => void; open: (url: string) => void }) {
  const [input, setInput] = useState("");
  const keyword = input.trim().toLocaleLowerCase();
  const found = licenses.filter((values) =>
    values.some((s) => s.toLocaleLowerCase().includes(keyword)),
  );
  return (
    <Sheet label={w.licenses} className="health-sheet" width={550} onClose={onClose}>
      <div className="f">
        <b>{w.licenses}</b>
        <span className="sp" />
        <IconButton icon="x" label={shared.cancel} onClick={onClose} />
      </div>
      <div className="srch">
        <input
          aria-label="搜索组件和许可原文"
          placeholder="搜索组件和许可原文"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
      </div>
      {!found.length && <Empty>没有符合的组件或许可</Empty>}
      {found.map(([name, license, body]) => (
        <details key={name}>
          <summary>
            {name} · {license}
          </summary>
          <pre>{body}</pre>
          <button
            type="button"
            className="bl"
            onClick={() => open(`https://www.npmjs.com/package/${name}`)}
          >
            在浏览器里看组件主页
          </button>
        </details>
      ))}
    </Sheet>
  );
}
