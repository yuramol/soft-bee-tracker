import { Suspense } from 'react';

import { PageHeader } from '@components/common/page-header/page-header';
import { TrackerWorkspace } from '@components/tracker/tracker-workspace/tracker-workspace';
import { TrackerWorkspaceSkeleton } from '@components/tracker/tracker-workspace/tracker-workspace-skeleton';
import { ROUTES } from '@/constants';
import { requireRouteAccess } from '@/lib/api/auth/server';
import content from './content.json';

export default async function TrackerPage() {
  await requireRouteAccess(ROUTES.TRACKER);
  const header = <PageHeader title={content.title} />;

  return (
    <Suspense fallback={<TrackerWorkspaceSkeleton header={header} />}>
      <TrackerWorkspace header={header} />
    </Suspense>
  );
}
