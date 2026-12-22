export type McpErrorCode =
  | 'mcp_disabled'
  | 'mcp_https_required'
  | 'mcp_invalid_url'
  | 'mcp_ssrf_blocked'
  | 'mcp_redirect_blocked'
  | 'mcp_redirect_limit'
  | 'mcp_timeout'
  | 'mcp_cancelled'
  | 'mcp_response_too_large'
  | 'mcp_unreachable'
  | 'mcp_protocol_error'
  | 'mcp_not_found'
  | 'mcp_conflict'
  | 'mcp_invalid_request'
  | 'mcp_server_revoked'
  | 'mcp_tool_not_approved'
  | 'mcp_tool_changed'
  | 'mcp_credentials_unavailable'
  | 'mcp_needs_confirmation'
  | 'mcp_no_pending'
  | 'mcp_same_turn'
  | 'mcp_confirm_expired'
  | 'mcp_unauthorized';

/** A content-free error: the code is safe to return to a model, browser, device or log; no URL, argument is included. */
export class McpError extends Error {
  readonly code: McpErrorCode;
  constructor(code: McpErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'McpError';
    this.code = code;
  }
}
