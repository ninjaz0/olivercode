import type { AppClient, CaptureMethods } from "@olivercode/contracts";

export function captureMock(): Pick<AppClient["shell"], keyof typeof CaptureMethods> {
  return {
    async captureList() {
      return {
        windows: [
          { id: "order", title: "订单详情 · 门店管理" },
          { id: "report", title: "十二月销售简报" },
        ],
      };
    },
    async captureChoose({ id }) {
      const canvas = document.createElement("canvas");
      canvas.width = 1040;
      canvas.height = 540;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error();
      ctx.fillStyle = "#f2f4f8";
      ctx.fillRect(0, 0, 1040, 540);
      ctx.fillStyle = "#27364d";
      ctx.fillRect(0, 0, 1040, 72);
      ctx.font = "600 24px system-ui";
      ctx.fillStyle = "#ffffff";
      ctx.fillText("松果商店    /    门店管理", 48, 46);
      ctx.beginPath();
      ctx.roundRect(44, 112, 952, 378, 18);
      ctx.fill();
      ctx.fillStyle = "#26334a";
      ctx.font = "600 32px system-ui";
      ctx.fillText(id === "order" ? "订单详情" : "十二月销售简报", 88, 184);
      ctx.font = "24px system-ui";
      ctx.fillStyle = "#40516a";
      for (const [i, s] of (id === "order"
        ? ["订单号      NO. 0218", "手机号      138 0000 0000", "状态         发货失败，请检查库存"]
        : ["咖啡豆      436 袋", "挂耳         225 盒", "滤纸         76 包"]
      ).entries())
        ctx.fillText(s, 88, 270 + 64 * i);
      return { image: canvas.toDataURL().split(",")[1] };
    },
    async captureText() {
      return { text: "订单号 NO. 0218\n手机号 138 0000 0000\n发货失败，请检查库存" };
    },
    async captureCancel() {
      return { ok: true };
    },
  };
}
