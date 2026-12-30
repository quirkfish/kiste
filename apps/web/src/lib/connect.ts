import { tokenSnippets } from "@/lib/tokens";

/** AI agents with their own instructions for connecting; `other` works with any MCP client. */
export const CONNECT_CLIENTS = ["claude", "codex", "other"] as const;
export type ConnectClient = (typeof CONNECT_CLIENTS)[number];

/** Suggested name of the agent; `other` has none, the person knows which one it is. */
export const CLIENT_NAMES: Record<ConnectClient, string> = {
  claude: "Claude Code",
  codex: "Codex",
  other: "",
};

/** Claude Code refuses a second server of the same name. */
export const CLAUDE_REMOVE = "claude mcp remove --scope user kiste";

/**
 * What a client needs to reach Kiste over MCP, always for all projects of the person and not only the current folder:
 * a command for Claude Code, a section of `~/.codex/config.toml` for Codex (its `mcp add` cannot take a token), and the
 * bare facts for everything else.
 */
export function connectSetup(client: ConnectClient, server: string, token: string): string {
  switch (client) {
    case "claude":
      return tokenSnippets(server, token).mcp;
    case "codex":
      return `[mcp_servers.kiste]\nurl = "${server}/mcp"\nhttp_headers = { "Authorization" = "Bearer ${token}" }`;
    case "other":
      return `kiste\n${server}/mcp (Streamable HTTP)\nAuthorization: Bearer ${token}`;
  }
}
