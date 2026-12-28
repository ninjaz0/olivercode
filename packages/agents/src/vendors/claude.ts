import type { VendorPreferences } from "@olivercode/contracts";

// The app owns idle scheduling. Keep the stricter read-only/text-only SDK
// options intact and never add browser access to a restricted session.
export function claudeSession(
  base?: Record<string, unknown>,
  prefs?: VendorPreferences,
  execute = false,
) {
  const existing = base?.claudeCode as
    | {
        options?: {
          settings?: Record<string, unknown>;
          disallowedTools?: string[];
          extraArgs?: Record<string, unknown>;
        };
      }
    | undefined;
  const options = existing?.options;
  const skills = prefs?.disabledSkills;
  return {
    ...base,
    claudeCode: {
      ...existing,
      options: {
        ...options,
        ...(prefs?.disabledTools?.length && {
          disallowedTools: [
            ...new Set([...(options?.disallowedTools ?? []), ...prefs.disabledTools]),
          ],
        }),
        ...(prefs?.chrome && execute && { extraArgs: { ...options?.extraArgs, chrome: null } }),
        settings: {
          ...options?.settings,
          idleCompaction: false,
          ...(skills?.length && {
            skillOverrides: Object.fromEntries(skills.map((name) => [name, "off"])),
          }),
        },
      },
    },
  };
}
