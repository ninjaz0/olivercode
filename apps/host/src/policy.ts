import { execFile } from "node:child_process";
import { verify } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, win32 } from "node:path";
import { promisify } from "node:util";
import { type EffectivePolicy, ManagedPolicy, ServiceError } from "@olivercode/contracts";
import { z } from "zod";
import { atomic } from "../../desktop/src/storage.ts";

export function policyLocation(platform = process.platform) {
  if (platform === "win32")
    return win32.join(process.env.ProgramFiles ?? "C:\\Program Files", "OliverCode", "policy.json");
  return platform === "darwin"
    ? "/Library/Application Support/OliverCode/policy.json"
    : "/etc/olivercode/policy.json";
}

export function checkedPolicy(data: unknown, now = Date.now(), minimum = 1) {
  const parsed = ManagedPolicy.safeParse(data);
  if (!parsed.success) throw new ServiceError("policy_invalid");
  const policy = parsed.data;
  if (policy.revision < minimum) throw new ServiceError("policy_rollback");
  if (policy.expiresAt !== undefined && policy.expiresAt <= now)
    throw new ServiceError("policy_expired");
  return policy;
}

export function policyText(json: string) {
  let value: unknown;
  try {
    value = JSON.parse(json.replace(/^\uFEFF/, ""));
  } catch {
    throw new ServiceError("policy_invalid");
  }
  return checkedPolicy(value);
}

const exec = promisify(execFile);
const shell = win32.join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
async function powershell(script: string, path?: string) {
  const { stdout } = await exec(
    shell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`,
    ],
    { windowsHide: true, env: { ...process.env, OC_POLICY_FILE: path } },
  );
  return stdout.trim();
}

async function exists(path: string) {
  try {
    return await lstat(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
}

// Check the containing directories as well. A protected file inside a writable
// directory could otherwise be renamed out of the way.
export async function protectedFile(path: string) {
  const file = await exists(path);
  if (!file) return;
  if (!file.isFile() || file.size > 1024 * 1024 || (await realpath(path)) !== path)
    throw new ServiceError("policy_unsafe");
  if (process.platform === "win32") {
    await powershell(
      `
      $item=Get-Item -LiteralPath $env:OC_POLICY_FILE
      do {
        $acl=Get-Acl -LiteralPath $item.FullName
        $trusted=@('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
        if($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw 'owner'}
        foreach($rule in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])){
          if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted -and ([int]$rule.FileSystemRights -band 0xD0156)){throw 'writable'}
        }
        $item=if($item.PSIsContainer){$item.Parent}else{$item.Directory}
      } while($item -and $item.Parent)
    `,
      path,
    );
  } else {
    for (let p = path; ; p = dirname(p)) {
      const info = await lstat(p);
      if (info.uid !== 0 || (info.mode & 0o022) !== 0 || info.isSymbolicLink())
        throw new ServiceError("policy_unsafe");
      if (p === dirname(p)) break;
    }
  }
  return readFile(path, "utf8");
}

const registry = String.raw`SOFTWARE\Policies\OliverCode`;
const domain = "com.olivercode.desktop";
const plist = `/Library/Managed Preferences/${domain}.plist`;
async function registryHas(key: string) {
  const reg = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  try {
    await exec(reg, ["query", `HKLM\\${key}`, "/v", "PolicyJson"], { windowsHide: true });
    return true;
  } catch (error) {
    // Exit code 1 means there is no such value. Anything else must not hide a rule.
    return (error as { code?: unknown }).code !== 1;
  }
}
async function nativePolicy() {
  // Most computers have no such key. Asking reg.exe takes a few milliseconds, while
  // PowerShell would hold up every start of the app by about a second.
  if (process.platform === "win32" && (await registryHas(registry))) {
    const raw = await powershell(
      `$key=[Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('${registry}'); if($key){$value=$key.GetValue('PolicyJson',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); if($null -ne $value){ConvertTo-Json -InputObject $value -Compress}}`,
    );
    if (raw)
      return {
        source: "registry" as const,
        path: `HKLM\\${registry}`,
        raw: z.string().parse(JSON.parse(raw)),
      };
  }
  if (process.platform === "darwin" && (await protectedFile(plist)) !== undefined) {
    const { stdout } = await exec("/usr/bin/plutil", [
      "-extract",
      "PolicyJson",
      "raw",
      "-o",
      "-",
      plist,
    ]);
    return { source: "profile" as const, path: plist, raw: stdout };
  }
}

export function selectPolicy(
  path: string,
  file?: string,
  native?: Awaited<ReturnType<typeof nativePolicy>>,
): EffectivePolicy {
  if (native && file !== undefined) throw new ServiceError("policy_conflict");
  if (native) return { path: native.path, source: native.source, policy: policyText(native.raw) };
  return file === undefined
    ? { path, source: "none" }
    : { path, source: "file", policy: policyText(file) };
}
export async function readPolicy() {
  const path = policyLocation();
  try {
    return selectPolicy(path, await protectedFile(path), await nativePolicy());
  } catch (error) {
    throw error instanceof ServiceError ? error : new ServiceError("policy_unreadable");
  }
}

const envelope = z.strictObject({ keyId: z.string(), body: z.string(), signature: z.base64() });
export type SignedPolicy = z.infer<typeof envelope>;
export interface PolicySource {
  // Supplied by the administrator. The document cannot choose a new trust root.
  keys: ReadonlyMap<string, string>;
  minimum: number;
  download(): Promise<SignedPolicy>;
}
export async function signedPolicy(source: PolicySource, cache: string, now = Date.now()) {
  function check(data: unknown) {
    const signed = envelope.parse(data);
    const key = source.keys.get(signed.keyId);
    if (
      !key ||
      !verify(null, Buffer.from(signed.body), key, Buffer.from(signed.signature, "base64"))
    )
      throw new ServiceError("policy_signature");
    const policy = checkedPolicy(JSON.parse(signed.body), now, source.minimum);
    if (!policy.expiresAt) throw new ServiceError("policy_expired");
    return policy;
  }
  let previous: SignedPolicy | undefined;
  if (await exists(cache)) previous = envelope.parse(JSON.parse(await readFile(cache, "utf8")));
  let downloaded: SignedPolicy;
  try {
    downloaded = await source.download();
  } catch {
    if (!previous) throw new ServiceError("policy_offline");
    return { source: "cache" as const, policy: check(previous) };
  }
  const policy = check(downloaded);
  if (previous && source.keys.has(previous.keyId)) {
    const prior = source.keys.get(previous.keyId);
    if (
      prior &&
      verify(null, Buffer.from(previous.body), prior, Buffer.from(previous.signature, "base64"))
    ) {
      const revision = ManagedPolicy.parse(JSON.parse(previous.body)).revision;
      if (
        policy.revision < revision ||
        (policy.revision === revision && previous.body !== downloaded.body)
      )
        throw new ServiceError("policy_rollback");
    }
  }
  await atomic(cache, JSON.stringify(envelope.parse(downloaded)));
  return { source: "remote" as const, policy };
}

export const xml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export function template(kind: "mdm" | "admx" | "adml" | "reg", policy: ManagedPolicy) {
  const json = JSON.stringify(checkedPolicy(policy));
  if (kind === "reg")
    return (
      "Windows Registry Editor Version 5.00\r\n\r\n[HKEY_LOCAL_MACHINE\\" +
      registry +
      ']\r\n"PolicyJson"=' +
      JSON.stringify(json) +
      "\r\n"
    );
  if (kind === "admx")
    return `<policyDefinitions revision="1.0" schemaVersion="1.0"><policyNamespaces><target prefix="oc" namespace="OliverCode.Policies"/></policyNamespaces><resources minRequiredRevision="1.0"/><supportedOn><definitions><definition name="Windows" displayName="$(string.Windows)"/></definitions></supportedOn><categories><category name="OC" displayName="$(string.OC)"/></categories><policies><policy name="Policy" class="Machine" displayName="$(string.Policy)" presentation="$(presentation.Policy)" key="${registry}"><parentCategory ref="OC"/><supportedOn ref="Windows"/><elements><text id="Json" valueName="PolicyJson" required="true" maxLength="32767"/></elements></policy></policies></policyDefinitions>`;
  if (kind === "adml")
    return `<policyDefinitionResources revision="1.0" schemaVersion="1.0"><displayName>OliverCode</displayName><description>OliverCode</description><resources><stringTable><string id="Windows">Windows</string><string id="OC">OliverCode</string><string id="Policy">组织规则</string></stringTable><presentationTable><presentation id="Policy"><textBox refId="Json"><label>组织规则 JSON</label><defaultValue>${xml(json)}</defaultValue></textBox></presentation></presentationTable></resources></policyDefinitionResources>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>PayloadType</key><string>Configuration</string><key>PayloadVersion</key><integer>1</integer>
<key>PayloadDisplayName</key><string>OliverCode</string><key>PayloadScope</key><string>System</string>
<key>PayloadIdentifier</key><string>${domain}.policy</string><key>PayloadUUID</key><string>87DDF869-BB1F-487D-BF45-BF4DDABD133D</string>
<key>PayloadContent</key><array><dict>
<key>PayloadType</key><string>com.apple.ManagedClient.preferences</string><key>PayloadVersion</key><integer>1</integer>
<key>PayloadIdentifier</key><string>${domain}.managed</string><key>PayloadUUID</key><string>A2412D8F-2679-4090-A4F7-683E70D0CD7C</string>
<key>PayloadContent</key><dict><key>${domain}</key><dict><key>Forced</key><array><dict>
<key>mcx_preference_settings</key><dict><key>PolicyJson</key><string>${xml(json)}</string></dict>
</dict></array></dict></dict></dict></array></dict></plist>`;
}
