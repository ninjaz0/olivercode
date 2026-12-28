import { renderMessage } from "@olivercode/render";
export function sales() {
  if (new URLSearchParams(location.search).has("table"))
    return [
      { kind: "message", role: "user", text: "把饮品按销量排个表，保留商品编号" },
      renderMessage({
        kind: "html",
        title: "12 月饮品销量",
        alt: "拿铁售出 412 杯，排在第一位。",
        html:
          "<table><thead><tr><th>商品编号</th><th>品名</th><th>销量（杯）</th></tr></thead>" +
          "<tbody><tr><td>00023</td><td>拿铁</td><td>412</td></tr><tr><td>00012</td><td>美式</td><td>356</td></tr><tr><td>00016</td><td>桂花乌龙</td><td>298</td></tr></tbody></table>",
      }),
    ];

  return [
    { kind: "message", role: "user", text: "看看这个月哪些饮品卖得好，画个图" },
    renderMessage({
      kind: "bars",
      title: "12 月各饮品销量（杯）",
      alt: "拿铁卖得最多，桂花乌龙排第三。",
      items: [
        { label: "拿铁", value: 412 },
        { label: "美式", value: 356 },
        { label: "桂花乌龙", value: 298 },
        { label: "燕麦拿铁", value: 187 },
        { label: "手冲", value: 64 },
      ],
    }),
    {
      kind: "message",
      role: "assistant",
      text: "拿铁卖得最好，桂花乌龙这个月才上，已经排到第三。",
    },
  ];
}

export function exampleAnswer() {
  return [
    { kind: "message", role: "user", text: "把每杯均价的公式和核对步骤写下来" },
    {
      kind: "message",
      role: "assistant",
      text: [
        "用总销售额除以总杯数。设单价为 $p_i$，销量为 $q_i$。",
        "$$\\bar p=\\frac{\\sum_i p_i q_i}{\\sum_i q_i}$$",
        "\x60\x60\x60mermaid\nflowchart LR\n A[汇总销售额] --> B[核对杯数] --> C[算出均价]\n\x60\x60\x60",
        "例如 $42 和 $18 是两笔金额。\x60$price\x60 保持原样。",
      ].join("\n\n"),
    },
  ];
}
