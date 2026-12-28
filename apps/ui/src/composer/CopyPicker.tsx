import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useClient } from "../app/client.tsx";
import { useSettings } from "../app/settings.tsx";
import { MenuItems } from "../app/shared.tsx";
import { Button, Icon, Spinner } from "../kit/basic.tsx";
import { type Anchor, anchorOf, Popover } from "../kit/overlay.tsx";
import { draftFor } from "./draft.ts";
import { type CopyOptions, copyOptions, copyReason } from "./launch.ts";
import { firstMockMenu, mockScene } from "./model.ts";
import { words } from "./text.ts";

export function CopyPicker({ dir }: { dir: string }) {
  const client = useClient();
  const { settings } = useSettings();
  const draft = draftFor(client);
  const state = useSyncExternalStore(draft.subscribe, draft.get);
  const copy = !!state.multi || (state.place ?? settings.copies.place) === "copy";
  const base = state.base?.dir === dir ? state.base.branch : undefined;
  const [options, setOptions] = useState<CopyOptions | null>();

  const [menu, show] = useState<{ branches: boolean; anchor: Anchor }>();
  const place = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (options !== undefined) return;
    let active = true;
    void copyOptions(client.engine, dir).then(
      (result) => {
        if (active) setOptions(result);
      },
      () => {
        if (active) setOptions(null);
      },
    );
    return () => {
      active = false;
    };
  }, [client, dir, options]);
  useEffect(() => {
    if (mockScene(client) === "wtp" && place.current && firstMockMenu(client))
      show({ branches: false, anchor: anchorOf(place.current) });
  }, [client]);
  const choose = (next: "folder" | "copy") => {
    draft.patch({ place: next });
    show(undefined);
  };
  const reason = options && !options.available ? copyReason(options) : undefined;
  const label = copy ? words.copy : words.here;
  return (
    <>
      {state.multi ? (
        <span className="pl">
          <Icon name="fork" size="s" />
          {words.copy}
        </span>
      ) : (
        <button
          ref={place}
          type="button"
          className="pl"
          aria-expanded={!!menu && !menu.branches}
          onClick={(e) => show({ branches: false, anchor: anchorOf(e.currentTarget) })}
        >
          <Icon name={copy ? "fork" : "folder"} size="s" />
          {label}
          <Icon name="cd" size="xs" />
        </button>
      )}
      {options === undefined ? (
        <Spinner />
      ) : options === null ? (
        <Button
          size="sm"
          onClick={() => {
            setOptions(undefined);
          }}
        >
          {words.copyFailed}
        </Button>
      ) : reason ? (
        <span className="am t12">{reason}</span>
      ) : (
        copy &&
        options.git &&
        !!options.branches.length && (
          <button
            type="button"
            className="pl oc-copy-base"
            title={base ?? words.currentHint}
            aria-expanded={menu?.branches ?? false}
            onClick={(e) => show({ branches: true, anchor: anchorOf(e.currentTarget) })}
          >
            <Icon name="branch" size="s" />
            <span className="el">{words.base(base)}</span>
            <Icon name="cd" size="xs" />
          </button>
        )
      )}
      {menu && (
        <Popover
          anchor={menu.anchor}
          width={338}
          label={menu.branches ? words.branchBaseHint : label}
          onClose={() => show(undefined)}
        >
          <MenuItems label={label}>
            {menu.branches ? (
              <>
                <button
                  type="button"
                  className="mi oc-permission"
                  aria-pressed={!base}
                  onClick={() => {
                    draft.patch({ base: undefined });
                    show(undefined);
                  }}
                >
                  <span>
                    <b>{words.current}</b>
                    <small className="k3 t12">{words.currentHint}</small>
                  </span>
                  <span className="sp" />
                  {!base && <Icon name="check" />}
                </button>
                <div className="sep" />
                <div className="lab">{words.branchBaseHint}</div>
                {options?.branches.map((branch) => (
                  <button
                    type="button"
                    className="mi"
                    key={branch}
                    title={branch}
                    aria-pressed={branch === base}
                    onClick={() => {
                      draft.patch({ base: { dir, branch } });
                      show(undefined);
                    }}
                  >
                    <Icon name="branch" size="s" />
                    <bdi className="el">{branch}</bdi>
                    <span className="sp" />
                    {branch === base && <Icon name="check" />}
                  </button>
                ))}
              </>
            ) : (
              <>
                {options?.available && (
                  <button
                    className="mi oc-permission"
                    type="button"
                    aria-pressed={copy}
                    onClick={() => choose("copy")}
                  >
                    <span>
                      <b>{words.copy}</b>
                      <small className="k3 t12">{words.copyHint}</small>
                    </span>
                    <span className="sp" />
                    {copy && <Icon name="check" />}
                  </button>
                )}
                <button
                  className="mi oc-permission"
                  type="button"
                  aria-pressed={!copy}
                  onClick={() => choose("folder")}
                >
                  <span>
                    <b>{words.here}</b>
                    <small className="k3 t12">{words.hereHint}</small>
                  </span>
                  <span className="sp" />
                  {!copy && <Icon name="check" />}
                </button>
              </>
            )}
          </MenuItems>
        </Popover>
      )}
    </>
  );
}
