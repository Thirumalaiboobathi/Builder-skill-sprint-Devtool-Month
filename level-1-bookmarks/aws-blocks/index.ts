/**
 * Backend — aws-blocks/index.ts
 *
 * Personal Bookmark Manager: private, per-user bookmark CRUD.
 *
 * This file defines the API, auth, and data model. The frontend imports
 * these exports directly via `import { ... } from 'aws-blocks'`.
 *
 * ─── IMPORTANT ───────────────────────────────────────────────────────────────
 * Do NOT use local files, in-memory arrays, or local databases for persistence.
 * Use Building Blocks for cloud persistence and other common cloud abstractions.
 * They work locally with automatic mocks and deploy to AWS with zero configuration.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { ApiNamespace, Scope, AuthBasic, DistributedTable, ApiError } from '@aws-blocks/blocks';
import { z } from 'zod';

const scope = new Scope('personal-bookmark-manager');

// ─── Auth ────────────────────────────────────────────────────────────────────
const auth = new AuthBasic(scope, 'auth', {
  passwordPolicy: { minLength: 8 },
  crossDomain: process.env.BLOCKS_SANDBOX === 'true',
});
export const authApi = auth.createApi();

// ─── Data ────────────────────────────────────────────────────────────────────
// Zod schema = runtime validation + TypeScript types + DynamoDB table shape.
const bookmarkSchema = z.object({
  userId: z.string(),       // partition key — every user only ever sees their own partition
  bookmarkId: z.string(),   // sort key — unique within a user, generated on the backend
  url: z.url(),
  title: z.string().trim().min(1).max(200),
  tag: z.string().trim().min(1).max(50),
  createdAt: z.string(),    // ISO 8601, generated on the backend
});

// Client-supplied fields only. userId/bookmarkId/createdAt are never accepted
// from the frontend — they're derived/generated server-side below.
const createBookmarkInput = bookmarkSchema.pick({ url: true, title: true, tag: true });

const bookmarks = new DistributedTable(scope, 'bookmarks', {
  schema: bookmarkSchema,
  key: { partitionKey: 'userId', sortKey: 'bookmarkId' },
});

// ─── API ─────────────────────────────────────────────────────────────────────
export const api = new ApiNamespace(scope, 'api', (context) => ({

  /** Create a bookmark for the signed-in user. userId/bookmarkId/createdAt are server-generated. */
  async createBookmark(input: z.infer<typeof createBookmarkInput>) {
    const user = await auth.requireAuth(context);

    const parsed = createBookmarkInput.safeParse(input);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message ?? 'Invalid bookmark', 400, {
        name: 'ValidationException',
      });
    }

    const bookmark = {
      userId: user.userId,
      bookmarkId: crypto.randomUUID(),
      ...parsed.data,
      createdAt: new Date().toISOString(),
    };
    await bookmarks.put(bookmark, { ifNotExists: true });
    return bookmark;
  },

  /** List bookmarks belonging to the signed-in user only — queries the userId partition, never scans. */
  async listBookmarks() {
    const user = await auth.requireAuth(context);
    return await Array.fromAsync(
      bookmarks.query({
        where: { userId: { equals: user.userId } },
        order: 'desc',
      }),
    );
  },

  /** Delete a bookmark. Scoped to (userId, bookmarkId) — a bookmarkId alone is never enough. */
  async deleteBookmark(bookmarkId: string) {
    const user = await auth.requireAuth(context);
    await bookmarks.delete({ userId: user.userId, bookmarkId });
    return { success: true };
  },
}));
