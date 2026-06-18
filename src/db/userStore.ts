import { config } from '../config';
import { NotFoundError } from '../errors';
import type { CreateUserInput, User } from '../types';

// Mutable mock store so POST /users can add to it. Kept as a Record keyed by id
// to mirror a simple table; nothing about the rest of the system depends on it
// being a real database.
const mockUsers: Record<number, User> = {
  1: { id: 1, name: 'John Doe', email: 'john@example.com' },
  2: { id: 2, name: 'Jane Smith', email: 'jane@example.com' },
  3: { id: 3, name: 'Alice Johnson', email: 'alice@example.com' },
};

// Tracks the next id to assign. Starts past the seeded ids.
let nextId =
  Object.keys(mockUsers).reduce((max, k) => Math.max(max, Number(k)), 0) + 1;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Simulated database read. Resolves the user after a fixed delay (200ms by
 * default), or rejects with a typed NotFoundError for an unknown id. The fixed
 * latency is what makes the cache and single-flight effects observable.
 *
 * Exported as a plain function (not a method) so tests can spy on it and assert
 * the single-flight call count.
 */
export async function getUser(id: number): Promise<User> {
  await delay(config.dbDelayMs);
  const user = mockUsers[id];
  if (user === undefined) {
    throw new NotFoundError(`User ${id} not found`);
  }
  return user;
}

/** Insert a new user, assigning the next id. Synchronous: it is a memory write. */
export function addUser(input: CreateUserInput): User {
  const user: User = { id: nextId, name: input.name, email: input.email };
  mockUsers[user.id] = user;
  nextId++;
  return user;
}
