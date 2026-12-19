import { lazy } from 'react';

/** TASK-556: the Generation lab (`?lab=generation`, src/main.tsx), a chunk of its own, fetched
 *  only there. */
export const GenerationLab = lazy(() => import('./genlab'));
