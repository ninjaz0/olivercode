import type { Attachment } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../app/client.tsx";
import { Icon } from "../kit/basic.tsx";
import { projectPath } from "../pages/task/path.ts";

function source(type: string, data?: string) {
  return data && /^image\/(png|jpeg|webp|gif|bmp)$/i.test(type)
    ? `data:${type};base64,${data}`
    : undefined;
}
export function Thumbnail({ file, dir }: { file: Attachment; dir?: string }) {
  const client = useClient();
  const [src, setSrc] = useState<string>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true;
    setSrc(undefined);
    fail(false);
    if (file.type === "file" && dir && /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.path)) {
      const path = projectPath(dir, file.path);
      if (path)
        void client.files
          .read({ projectDir: dir, path })
          .then((value) => {
            if (active && value.kind === "binary") setSrc(source(value.mimeType, value.data));
          })
          .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [client, dir, file]);
  const image = file.type === "image" ? source(file.mimeType, file.data) : src;
  return image && !failed ? (
    <img draggable={false} className="oc-thumbnail" src={image} alt="" onError={() => fail(true)} />
  ) : (
    <Icon size="s" name={file.type === "image" ? "img" : "file"} />
  );
}
