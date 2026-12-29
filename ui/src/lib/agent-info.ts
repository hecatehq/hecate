import type { ChatAgentInfoRecord } from "../types/chat";

export function formatAgentInfoLabel(info: ChatAgentInfoRecord | undefined): string {
  const name = info?.title?.trim() || info?.name?.trim() || "";
  const version = info?.version?.trim() || "";
  if (!name) return version;
  return version ? `${name} ${version}` : name;
}

export function formatACPProtocol(info: ChatAgentInfoRecord | undefined): string {
  const version = info?.protocol_version;
  return version === 1 || version === 2 ? `ACP v${version}` : "";
}
