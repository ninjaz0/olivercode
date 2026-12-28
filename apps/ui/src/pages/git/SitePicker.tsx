import { type ForgeRepo, siteGitUrl } from "@olivercode/contracts";
import { useCallback } from "react";
import { useClient } from "../../app/client.tsx";
import { sites, siteText as t } from "../pr/text.ts";
import { clean, useRead } from "./shared.tsx";

export function SitePicker({
  publish = false,
  selected,
  busy,
  choose,
}: {
  publish?: boolean;
  selected?: ForgeRepo;
  busy: boolean;
  choose: (repo?: ForgeRepo) => void;
}) {
  const { forge } = useClient();
  const query = useRead(
    useCallback(async () => {
      const { sites } = await forge.sites({});
      return sites.filter((row) => (!publish || row.publish) && siteGitUrl(row.repo));
    }, [forge, publish]),
  );
  if (!query.data?.length) return null;
  return (
    <select
      className="fld"
      aria-label={t.site}
      value={selected?.site?.id ?? ""}
      disabled={busy}
      onChange={(e) => choose(query.data?.find((row) => row.repo.site.id === e.target.value)?.repo)}
    >
      <option value="">{publish ? t.newGitHub : t.fromSite}</option>
      {query.data.map(({ repo, account }) => (
        <option key={repo.site.id} value={repo.site.id}>
          {sites[repo.site.kind].label} · {clean(repo.owner)}/{clean(repo.name)} ·{" "}
          {clean(repo.site.origin)} · {clean(account)}
        </option>
      ))}
    </select>
  );
}
