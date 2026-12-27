import type { Blank, BlankValues, ToolFile, ToolManifest } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Icon, Segmented, Spinner, Toggle } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { pickers } from "./actions.ts";
import { sizeLabel, useOperation } from "./common.tsx";
import { basename, blanksOf, previewPrompts, reading } from "./model.ts";
import { fields, t } from "./text.ts";

interface FormProps {
  manifest: ToolManifest;
  toolId?: string;
  files: ToolFile[];
  values: BlankValues;
  change: (values: BlankValues) => void;
  preview?: boolean;
  expanded?: boolean;
  additions?: string[];
}
function Field({ blank, values, change }: { blank: Blank } & Pick<FormProps, "values" | "change">) {
  const client = useClient();
  const { run, busy } = useOperation();
  const { type, name, sentence, options } = blank;
  const raw = reading(blank, values);
  const value = String(raw);
  const put = (next: string | boolean) => change({ ...values, [name]: next });
  if (type === "switch")
    return (
      <div className="sr tools-switch">
        <span>{sentence || name}</span>
        <span className="v">
          <Toggle
            label={sentence || name}
            checked={raw === true || raw === "true"}
            onChange={put}
          />
        </span>
      </div>
    );
  function input() {
    switch (type) {
      case "long":
        return (
          <textarea
            aria-label={name}
            className="fld"
            rows={3}
            value={value}
            onChange={(e) => put(e.target.value)}
          />
        );
      case "file":
        return (
          <button
            type="button"
            className="fld f tools-file"
            aria-label={name}
            title={value || t.pickFile}
            disabled={busy}
            onClick={() =>
              run(async () => {
                const { paths } = await pickers(client).pickFiles({ multiple: false });
                if (paths[0]) put(paths[0]);
              })
            }
          >
            {busy ? <Spinner /> : <Icon name="file" size="s" />}
            <span className="el">{value ? basename(value) : t.pickFile}</span>
          </button>
        );
      case "pick": {
        const distinct = [...new Set(options.filter((o) => o.trim()))];
        if (distinct.length > 0 && distinct.length <= 4 && distinct.join("").length <= 20)
          return (
            <Segmented
              label={name}
              size="sm"
              wide
              value={value}
              options={distinct.map((o) => ({ value: o, label: o }))}
              onChange={put}
            />
          );
        return (
          <select
            aria-label={name}
            className="fld"
            value={value}
            onChange={(e) => put(e.target.value)}
          >
            <option value="">{fields.pick}</option>
            {distinct.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        );
      }
      default:
        return (
          <input
            className="fld"
            aria-label={name}
            value={value}
            onChange={(e) => put(e.target.value)}
          />
        );
    }
  }
  return (
    <div className="fg">
      <span>{name}</span>
      {input()}
    </div>
  );
}

export function ToolForm({
  manifest,
  toolId,
  files,
  values,
  change,
  preview,
  expanded,
  additions = [],
}: FormProps) {
  const client = useClient();
  const { busy, run } = useOperation();
  const [show, setShow] = useState(preview || expanded || false);
  const [file, setFile] = useState<{ name: string; text?: string; truncated: boolean }>();
  const blanks = blanksOf(manifest);
  const result = show ? previewPrompts(manifest, values) : undefined;
  return (
    <>
      {blanks.length > 0 && (
        <div className="tools-fields">
          {blanks.map((blank) => (
            <Field key={blank.name} blank={blank} values={values} change={change} />
          ))}
        </div>
      )}
      {(files.length > 0 || additions.length > 0) && (
        <>
          <div className="gh tools-files-label">{t.files}</div>
          <div className="gp">
            {files.map((item) => (
              <button
                key={item.path}
                type="button"
                className="fr"
                title={item.path}
                disabled={busy || !toolId}
                onClick={() =>
                  run(async () => {
                    if (toolId)
                      setFile({
                        name: item.path,
                        ...(await client.tools.readFile({ toolId, path: item.path })),
                      });
                  })
                }
              >
                <Icon name="file" size="s" />
                <span className="el">{item.path}</span>
                <span className="sp" />
                <span className="k3 n t12">{sizeLabel(item.size)}</span>
              </button>
            ))}
            {additions.map((path) => (
              <div key={path} className="fr">
                <Icon name="file" size="s" />
                <span className="el">{path}</span>
                <span className="sp" />
                <span className="k3 t12">{t.pending}</span>
              </div>
            ))}
          </div>
        </>
      )}
      <button
        type="button"
        className="gh tools-final"
        aria-expanded={show}
        onClick={() => setShow(!show)}
      >
        <span className="ar">
          <Icon name="cr" size="xs" />
        </span>
        {t.final}
      </button>
      {result?.error ? (
        <p role="alert" className="rd">
          {result.error}
        </p>
      ) : (
        result?.text && <pre className="outp tools-prompt">{result.text}</pre>
      )}
      {file && (
        <Sheet
          label={file.name}
          width={580}
          className="tools-sheet"
          onClose={() => setFile(undefined)}
        >
          <h3>{file.name}</h3>
          <pre className="outp tools-prompt">{file.text ?? t.binary}</pre>
          {file.text && file.truncated && <p>{t.truncated}</p>}
          <div className="bs">
            <Button onClick={() => setFile(undefined)}>{t.close}</Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
