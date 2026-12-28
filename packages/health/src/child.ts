import { type Operation, perform } from "./maintenance.ts";

process.on("disconnect", () => process.exit(0));
process.once("message", async (op: Operation) => {
  try {
    const value = await perform(op);
    process.send?.({ value }, () => process.disconnect());
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const code = [
      "integrity",
      "space",
      "stale_plan",
      "backup_failed",
      "unsafe_backup",
      "unsafe_file",
    ].includes(message)
      ? message
      : message.includes("locked")
        ? "busy"
        : "maintenance_failed";
    process.send?.({ code }, () => process.disconnect());
  }
});
