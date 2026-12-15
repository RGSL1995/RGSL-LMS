import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

type QueryResponse<T = any> = {
  data: T;
  error: { message: string; code?: string } | null;
};

interface FallbackQueryBuilder extends PromiseLike<QueryResponse<any[]>> {
  select: (cols?: string) => FallbackQueryBuilder;
  insert: (rows: unknown) => Promise<QueryResponse<null>>;
  upsert: (rows: unknown) => Promise<QueryResponse<null>>;
  update: (vals: unknown) => FallbackQueryBuilder;
  delete: () => FallbackQueryBuilder;
  eq: (col: string, val: unknown) => FallbackQueryBuilder;
  not: (col: string, op: string, val: unknown) => FallbackQueryBuilder;
  in: (col: string, vals: unknown[]) => FallbackQueryBuilder;
  order: (col: string, opts?: { ascending?: boolean }) => FallbackQueryBuilder;
  maybeSingle: () => Promise<QueryResponse<null>>;
}

function createFallbackQueryBuilder(): FallbackQueryBuilder {
  const result: QueryResponse<any[]> = { data: [], error: null };
  const builder: FallbackQueryBuilder = {
    select: () => builder,
    insert: () => Promise.resolve({ data: null, error: null }),
    upsert: () => Promise.resolve({ data: null, error: null }),
    update: () => builder,
    delete: () => builder,
    eq: () => builder,
    not: () => builder,
    in: () => builder,
    order: () => builder,
    maybeSingle: () => Promise.resolve({ data: null, error: null }),
    then: (onfulfilled, onrejected) => Promise.resolve(result).then(onfulfilled, onrejected),
  };
  return builder;
}

export async function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Fallback gracefully to local-only mode if Supabase env vars are not yet configured.
  if (!url || !anonKey) {
    return {
      auth: {
        getUser: async () => ({
          data: { user: { id: "local-user" } },
          error: null,
        }),
      },
      from: (_table: string) => createFallbackQueryBuilder(),
    };
  }

  const cookieStore = await cookies();

  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          );
        } catch {
          // Ignore cookie writes from Server Components where cookies are read-only.
        }
      },
    },
  });
}
