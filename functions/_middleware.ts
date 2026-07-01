import { requireAdminAccess, type AdminAccessData, type AdminAccessEnv } from './_shared/admin-access';

type RootContext = EventContext<AdminAccessEnv, string, AdminAccessData>;

function isAdminPath(pathname: string): boolean {
  return (
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname === '/api/admin' ||
    pathname.startsWith('/api/admin/')
  );
}

export const onRequest: PagesFunction<AdminAccessEnv, string, AdminAccessData> = async (context: RootContext) => {
  if (!isAdminPath(new URL(context.request.url).pathname)) {
    return await context.next();
  }

  return await requireAdminAccess(context);
};
