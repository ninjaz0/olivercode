import { type AppSettings, assetId } from "@olivercode/contracts";
export function references(s: AppSettings) {
  const a = s.appearance;
  return new Set(
    [
      a?.light,
      a?.dark,
      a?.previous?.light,
      a?.previous?.dark,
      ...(a?.library ?? []),
      a?.picture,
      a?.css,
      a?.advancedCss,
      s.sounds?.waiting,
      s.sounds?.failed,
      s.sounds?.finished,
    ].filter((v): v is string => !!v && assetId.safeParse(v).success),
  );
}
