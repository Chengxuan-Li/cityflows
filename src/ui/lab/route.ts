import { lazy } from 'react';

/** TASK-547: the Building lab (`?lab=buildings`, src/main.tsx), a chunk of its own, fetched only
 *  there. */
export const BuildingLab = lazy(() => import('./lab'));
