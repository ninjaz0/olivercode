import { renderMessage } from "@olivercode/render";
export function sales() {
  if (new URLSearchParams(location.search).has("brief"))
    return [
      {
        kind: "message",
        role: "user",
        text: "画一下这周销量和品类占比，补上跟单流程，整理成一页简报。",
      },
      renderMessage({
        kind: "line",
        title: "本周销量（杯）",
        alt: "周六售出 238 杯，是本周最高。",
        items: [128, 154, 146, 167, 204, 238, 197].map((value, i) => ({
          label: `周${"一二三四五六日"[i]}`,
          value,
        })),
      }),
      renderMessage({
        kind: "pie",
        title: "各类饮品销量占比",
        alt: "咖啡约占六成。",
        items: [
          { label: "咖啡", value: 744 },
          { label: "鲜奶茶", value: 268 },
          { label: "果茶", value: 147 },
          { label: "其他", value: 75 },
        ],
      }),
      renderMessage({
        kind: "flow",
        title: "门店跟单流程",
        alt: "订单由店员核对库存，缺货时联系顾客。",
        steps: ["收到订单", "核对库存", "出杯并通知取餐", "联系顾客更换或退款"],
        links: [
          { from: 1, to: 2 },
          { from: 2, to: 3, label: "有货" },
          { from: 2, to: 4, label: "缺货" },
        ],
      }),
      renderMessage({
        kind: "page",
        title: "咖啡店 · 一周简报",
        alt: "12 月 21 日至 27 日　｜　门店销售",
        html: '<section class="grid"><div class="card"><small>本周销量</small><h2>1,234 杯</h2><span class="accent">比上周多 96 杯</span></div><div class="card"><small>周末销量</small><h2>435 杯</h2><span class="accent">占全周 35.3%</span></div></section><h3>下周备货</h3><p>周六销量达到 238 杯。周五闭店前备好咖啡豆与鲜奶，周末午后加开一个取餐口。</p><details><summary>查看分类明细</summary><table><tr><th>品类</th><th>销量</th></tr><tr><td>咖啡</td><td>744 杯</td></tr><tr><td>鲜奶茶</td><td>268 杯</td></tr><tr><td>果茶</td><td>147 杯</td></tr><tr><td>其他</td><td>75 杯</td></tr></table></details>',
      }),
    ];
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
