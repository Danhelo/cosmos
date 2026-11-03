import type { Me } from "../api";
import { Callout } from "./ui";

/**
 * What the connect guides say when a site admin turned MCP off (COSMOS_MCP) or apps may not register themselves
 * (COSMOS_OAUTH_DCR), from `/api/me`; nothing when both are on (or the server is older and does not say).
 */
export function McpStatus({ me }: { me: Me | undefined }) {
  if (me?.mcp === false) {
    return (
      <Callout tone="notice" title="This server has MCP turned off." className="mcp-status">
        A site admin turned it off (<code>COSMOS_MCP=false</code>), so apps cannot connect to cosmos here. Ask one to turn it on; until then scripts
        can read runs through the REST API with an API token.
      </Callout>
    );
  }
  if (me?.oauth_dcr === false) {
    return (
      <Callout tone="info" title="Apps cannot register themselves on this server." className="mcp-status">
        A site admin turned dynamic client registration off (<code>COSMOS_OAUTH_DCR=false</code>). Apps that identify themselves with a client
        metadata document still sign in; for any other app, send an API token as a bearer header instead.
      </Callout>
    );
  }
  return null;
}
