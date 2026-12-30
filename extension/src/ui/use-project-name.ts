import { useEffect, useState } from 'react';

import type { TrackerProject } from '../shared/tracker';
import content from './content.json';

const FIRST_LOAD = 'first-load';

/**
 * The name of the timer's project. The projects load as soon as the user is known to be signed in, next to the
 * timer and not after it, so a timer started later already has its name too.
 */
export function useProjectName(projectId: string | null, isSignedIn: boolean, loadProjects: () => Promise<TrackerProject[]>): ProjectName {
  const [loaded, setLoaded] = useState<LoadedProjects | null>(null);
  const name = loaded?.projects.find((project) => project.id === projectId)?.name;
  const isLoaded = projectId === null || name !== undefined || loaded?.checkedId === projectId;
  const loadKey = getLoadKey();

  // the next user may see other projects
  if (!isSignedIn && loaded !== null) {
    setLoaded(null);
  }

  useEffect(() => {
    if (loadKey === null) {
      return;
    }

    let isCurrent = true;
    const checkedId = loadKey === FIRST_LOAD ? null : loadKey;

    void loadProjects()
      .then((projects) => {
        if (isCurrent) {
          setLoaded({ projects, checkedId });
        }
      })
      .catch(() => {
        if (isCurrent) {
          setLoaded((current) => ({ projects: current?.projects ?? [], checkedId }));
        }
      });

    return () => {
      isCurrent = false;
    };
  }, [loadKey, loadProjects]);

  /** Stays the same when the timer arrives during the first load, so that load is not repeated. */
  function getLoadKey(): string | null {
    if (!isSignedIn) {
      return null;
    }

    if (loaded === null) {
      return FIRST_LOAD;
    }

    // the project is newer than the list, or the first load failed. asked once per project
    return isLoaded ? null : projectId;
  }

  return { name: name ?? content.fallbackProjectName, isLoaded };
}

interface ProjectName {
  name: string;
  // true after a failed load too, and then the name is the fallback
  isLoaded: boolean;
}

interface LoadedProjects {
  projects: TrackerProject[];
  // the project this load was repeated for
  checkedId: string | null;
}
