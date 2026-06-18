// Shared domain types. Kept tiny and explicit so the cache, service, and HTTP
// layers all speak the same shape without importing express types into the core.

export interface User {
  id: number;
  name: string;
  email: string;
}

// Body shape accepted by POST /users. The server assigns the id, so it is not
// part of the input contract; zod validates this at the edge (see routes/users).
export interface CreateUserInput {
  name: string;
  email: string;
}

// Snapshot returned by the cache. Numbers only, safe to serialize directly.
export interface CacheStats {
  hits: number;
  misses: number;
  size: number;
  evictions: number;
}

// Venue document served by the additive GET /venue endpoint. The structure is
// opaque to the backend (it only caches and forwards it), so the payload is
// typed as an unknown JSON object plus the few fields we assert on at load.
export interface Venue {
  venueId: string;
  name: string;
  map: { width: number; height: number };
  sections: unknown[];
}
