/** Single-user v1: the only agent instance clients may address. Multi-user derives this from the session. */
export const OWNER_AGENT_NAME = "owner";

/** Single-user v1: every query is scoped to this server-derived id, never to client input. */
export const OWNER_USER_ID = "owner";
