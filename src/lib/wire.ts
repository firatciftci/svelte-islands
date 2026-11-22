import type { PageState, Shell } from "./part.js";

export const HANDOFF = "__svelteIslands";
export const STREAM_CALL = "__svelteIslandsStream";
export const CSR_GLOBAL = "__svelteIslandsCsr";
export const PAYLOAD_ID = "svelte-islands";
export const SCOPE_KEY = "svelte-islands:scope";
export const EXPOSE_KEY = "svelte-islands:expose";

export type Handoff = {
  isClaiming?: boolean;
  early?: Map<string, Promise<string | null>>;
  arrived?: Map<string, string | null>;
  streamed?: Map<string, (html: string | null) => void>;
};

export type SentContext = Array<
  [isSymbol: boolean, name: string, value: unknown]
>;

export type SentIsland = Omit<Shell, "scope" | "context" | "page"> & {
  scope: {
    at: number | null;
    names: Array<string>;
    own: Record<string, unknown>;
    live: Array<string>;
  } | null;
  context: SentContext;
};

export type SentPage = {
  scopes: Array<Record<string, unknown>>;
  /** Each island in page order, or its part's hash when it can't be sent. */
  islands: Array<SentIsland | string>;
  script: { id: string; page: PageState; context: SentContext } | null;
  version?: string;
};
