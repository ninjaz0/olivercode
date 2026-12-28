import { networkEnvironment } from "./proxy.ts";

// What a shell needs before it can run anything. Without the standard Windows
// names PowerShell takes half a minute to start, and build tools cannot find
// their system folders. Add networking separately, without forwarding other variables.
const inherited =
  /^(?:path|pathext|systemroot|systemdrive|windir|comspec|psmodulepath|programdata|allusersprofile|public|program(?:files|w6432)(?:\(x86\))?|commonprogram(?:files|w6432)(?:\(x86\))?|localappdata|appdata|home|homedrive|homepath|userprofile|username|userdomain|user|logname|computername|os|number_of_processors|processor_[a-z0-9_]+|temp|tmp|tmpdir|lang|lc_[a-z]+|shell)$/i;

export function shellEnvironment(source: NodeJS.ProcessEnv = process.env) {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) if (inherited.test(key)) env[key] = value;
  return networkEnvironment(env);
}
