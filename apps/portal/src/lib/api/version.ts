// The gateway's public, same-origin build info, served at the ORIGIN ROOT (not under
// /portal) without auth: GET /version -> { version, gitSha, builtAt }. A pure consumer:
// the key menu shows what the gateway reports.
export interface BuildInfo {
  version: string;
  gitSha: string;
  builtAt: string;
}

export async function getVersion(
  fetchFn: typeof fetch = fetch,
): Promise<BuildInfo> {
  const res = await fetchFn("/version", {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`/version responded ${res.status}`);
  return (await res.json()) as BuildInfo;
}
