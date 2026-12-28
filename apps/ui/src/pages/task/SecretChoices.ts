import type { SavedSecret, SecretRequest } from "@olivercode/contracts";

const normalized = (s: string) => s.normalize("NFKC").trim().toLowerCase();
export function matchingSecrets(
  saved: SavedSecret[],
  request: Pick<SecretRequest, "service" | "field">,
) {
  const service = normalized(request.service);
  const field = normalized(request.field);
  // Match complete user-supplied names, never substrings from an AI's description.
  return saved.filter((s) => {
    const name = normalized(s.name);
    return name === service || name === field || name === `${service}.${field}`;
  });
}
