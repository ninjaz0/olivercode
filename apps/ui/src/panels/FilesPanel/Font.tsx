import { useEffect, useRef, useState } from "react";
import { useSettings } from "../../app/settings.tsx";
import { Empty } from "../../kit/basic.tsx";
import { Session } from "../../render/session.ts";
import type { Sample } from "./font.worker.ts";
import { errorText, Loading, useBlob } from "./Preview.tsx";
import type { Source } from "./source.ts";
import { t } from "./text.ts";
export default function Font({ file, path }: Source) {
  const root = useRef<HTMLDivElement>(null);
  const { settings } = useSettings();
  const [sample, type] = useState<string>(t.sample);
  const [blob, set] = useState<Blob>();
  const [error, fail] = useState("");
  const url = useBlob(blob);
  useEffect(() => {
    if (!root.current) return;
    const host = root.current;
    let live = true;
    let job: Session<Sample, Blob> | undefined;
    function render() {
      job?.stop();
      const ink = getComputedStyle(host).color;
      const active = new Session<Sample, Blob>(
        new Worker(new URL("./font.worker.ts", import.meta.url), { type: "module" }),
      );
      job = active;
      void active
        .request({ file, sample, ink }, 5000)
        .then(
          (data) => {
            if (live && active === job) set(data);
          },
          (e) => {
            if (live && active === job) fail(errorText(e));
          },
        )
        .finally(() => active.stop());
    }
    const timer = setTimeout(render, 180);
    const media = matchMedia("(prefers-color-scheme:dark)");
    if (settings.theme === "system") media.addEventListener("change", render);
    return () => {
      live = false;
      clearTimeout(timer);
      media.removeEventListener("change", render);
      job?.stop();
    };
  }, [sample, file, settings.theme]);
  return (
    <>
      <div className="fv-bar" ref={root}>
        <input
          className="sp"
          value={sample}
          aria-label={t.specimen}
          maxLength={80}
          onChange={(e) => type(e.target.value)}
        />
        <span className="k2">{t.noInstall}</span>
      </div>
      {error ? (
        <Empty>{error}</Empty>
      ) : url ? (
        <div className="pb fv-article">
          <img src={url} alt={path} />
        </div>
      ) : (
        <Loading />
      )}
    </>
  );
}
