import { z } from "zod";
import { done, id, none, type ServiceDef, time } from "./service.ts";

const percent = z.number().min(0).max(100);
export const HealthSettings = z.object({
  // Zero follows the machine's recommended task count.
  parallel: z.int().min(0).max(6).default(0),
  preset: z.enum(["off", "quiet", "normal", "frequent"]).default("normal"),
  // Overrides are in seconds. Unset values follow the chosen preset.
  activeSeconds: z.int().min(15).max(3600).optional(),
  idleSeconds: z.int().min(30).max(3600).optional(),
  pauseLocked: z.boolean().default(true),
  pauseBattery: z.boolean().default(false),
  pauseLow: z.boolean().default(true),
  protectLinux: z.boolean().default(true),
  alerts: z.boolean().default(true),
  mutedUntil: time.default(0),
  autoClean: z.boolean().default(true),
  reclaim: z.boolean().default(false),
  logDays: z
    .union([z.literal(1), z.literal(7), z.literal(14), z.literal(30), z.literal(90)])
    .default(7),
  spellcheck: z.boolean().optional(),
  badge: z.boolean().default(true),
  sticky: z.boolean().default(false),
});
export type HealthSettings = z.infer<typeof HealthSettings>;
export const PowerState = z.strictObject({
  locked: z.boolean(),
  battery: z.boolean(),
  level: percent.optional(),
});
export type PowerState = z.infer<typeof PowerState>;
export const Pressure = z.enum(["memory", "disk", "cpu", "io"]);
export type Pressure = z.infer<typeof Pressure>;
export const HealthReading = z.object({
  at: time,
  available: time.optional(),
  memory: time.optional(),
  free: time.optional(),
  cpu: percent.optional(),
  ioMs: time.optional(),
  warnings: z.array(Pressure),
});
export type HealthReading = z.infer<typeof HealthReading>;
// Firmware and graphics keep part of the memory, so an 8 GB PC reports about 7.8.
export function recommendedTasks(bytes: number) {
  return Math.min(6, Math.max(1, Math.floor(bytes / (4 * 1024 ** 3) + 0.2)));
}
export const HealthCapacity = z.strictObject({
  memory: time,
  available: time,
  perTask: time,
  recommended: z.int().min(1).max(6),
});
const metrics = {
  memory: time.optional(),
  cpu: z.number().nonnegative().optional(),
  children: z.int().nonnegative().optional(),
};
export const HealthTask = z.strictObject({
  taskId: id,
  turnId: id,
  ...metrics,
});
export type HealthTask = z.infer<typeof HealthTask>;
export const HealthCheck = z.strictObject({
  checkId: z.uuid(),
  kind: z.enum(["inspect", "quota", "action", "repair", "clean", "reclaim"]),
  taskId: id.optional(),
  agentId: id.optional(),
  title: z.string().max(120).optional(),
  ...metrics,
});
export type HealthCheck = z.infer<typeof HealthCheck>;
export type HealthItem = HealthCheck | HealthTask;
export const MaintenanceKind = z.enum(["clean", "reclaim", "repair"]);
export type MaintenanceKind = z.infer<typeof MaintenanceKind>;
export const MaintenancePlan = z.object({
  planId: z.uuid(),
  kind: MaintenanceKind,
  bytes: time,
  reusable: time,
  free: time.optional(),
  records: time,
  expired: time,
  problems: z.array(z.enum(["integrity", "space", "busy", "search"])),
});
export type MaintenancePlan = z.infer<typeof MaintenancePlan>;
const backup = z.object({ id: z.uuid(), at: time, bytes: time });
export type HealthBackup = z.infer<typeof backup>;
export const MaintenanceStatus = z.object({
  kind: MaintenanceKind,
  jobId: z.uuid(),
  state: z.enum(["running", "completed", "cancelled", "failed"]),
  code: id.optional(),
  reclaimed: time.optional(),
  removed: time.optional(),
  backupId: z.uuid().optional(),
});
export type MaintenanceStatus = z.infer<typeof MaintenanceStatus>;
export const HealthState = z.object({
  power: PowerState,
  active: z.boolean(),
  paused: z.enum(["off", "locked", "battery", "low"]).optional(),
  reading: HealthReading.optional(),
  job: MaintenanceStatus.optional(),
});
export type HealthState = z.infer<typeof HealthState>;
export const HealthApi = {
  methods: {
    battery: { input: z.strictObject({ level: percent.nullable() }), output: done },
    status: { input: none, output: HealthState },
    check: { input: none, output: HealthReading },
    capacity: { input: none, output: HealthCapacity },
    tasks: { input: none, output: z.array(z.union([HealthTask, HealthCheck])) },
    stopCheck: { input: z.strictObject({ checkId: z.uuid() }), output: done },
    // Only the task and current turn can be chosen, never a process ID.
    stop: { input: z.strictObject({ taskId: id, turnId: id }), output: done },
    preview: { input: z.strictObject({ kind: MaintenanceKind }), output: MaintenancePlan },
    run: { input: z.strictObject({ planId: z.uuid() }), output: MaintenanceStatus },
    cancel: { input: z.strictObject({ jobId: z.uuid() }), output: done },
    backups: { input: none, output: z.array(backup) },
    removeBackups: {
      input: z.strictObject({ ids: z.array(z.uuid()).min(1).max(100) }),
      output: done,
    },
  },
  events: z.object({ type: z.literal("changed"), state: HealthState }),
} satisfies ServiceDef;
