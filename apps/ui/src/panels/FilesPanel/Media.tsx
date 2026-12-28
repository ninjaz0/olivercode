import { useEffect, useState } from "react";
import { Empty } from "../../kit/basic.tsx";
import { Loading, useBlob } from "./Preview.tsx";
import type { Source } from "./source.ts";
import { t } from "./text.ts";

export default function Media({ file, path }: Source) {
  const url = useBlob(file);
  const [broken, fail] = useState(false);
  const [loaded, set] = useState(false);
  useEffect(() => {
    if (loaded) return;
    const timer = setTimeout(() => fail(true), 15000);
    return () => clearTimeout(timer);
  }, [loaded]);
  if (broken) return <Empty>{t.mediaUnavailable}</Empty>;
  if (!url) return <Loading />;
  const props = {
    src: url,
    controls: true,
    preload: "metadata",
    onError: () => fail(true),
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const media = e.currentTarget;
      if (
        !Number.isFinite(media.duration) ||
        media.duration > 86400 ||
        (media instanceof HTMLVideoElement &&
          (media.videoWidth > 8192 ||
            media.videoHeight > 8192 ||
            media.videoWidth * media.videoHeight > 16000000))
      ) {
        media.pause();
        fail(true);
        return;
      }
      set(true);
    },
    controlsList: "nodownload noremoteplayback",
    disableRemotePlayback: true,
    "aria-label": path,
  };
  return (
    <div className="pb files-picture fv-media">
      {!loaded && <Loading />}
      {/\.(mp4|webm|mov|m4v|ogv)$/i.test(path) ? (
        <video {...props} disablePictureInPicture>
          <track kind="captions" />
        </video>
      ) : (
        <audio {...props}>
          <track kind="captions" />
        </audio>
      )}
      <bdi className="k2">
        {path} · {t.size(file.size)}
      </bdi>
    </div>
  );
}
