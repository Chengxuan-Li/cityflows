/** The page's first script, small: the live preview, or a recording of it where that cannot be. */
import { beginPage, trouble, type Reason } from '../fallback/trouble';

const recording = async (why: Reason) => {
  const { showRecording } = await import('../fallback/fallback');
  showRecording(why);
};

const why = beginPage();
if (why) void recording(why);
else
  import('./main').catch((error: unknown) => {
    console.warn('start', error);
    trouble.seen(false);
    // The map says so where the browser knows WebGL 2 and the graphics card does not give it.
    const none = error instanceof Error && error.name === 'GPUInitializationError';
    void recording(none ? 'webgl' : 'start');
  });
