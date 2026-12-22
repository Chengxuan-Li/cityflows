import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { scenarios } from './fixtures/scenarios';
import { App } from './ui/App';
import { GenerationLab } from './ui/genlab/route';
import { BuildingLab } from './ui/lab/route';
import { featureEnabled } from './ui/features';
import { useAppStore } from './ui/store';
import './ui/app.css';

if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
  const engine = () => {
    const session = useAppStore.getState().session;
    if (!session) throw new Error('Open a project before querying the engine');
    return session.engine;
  };
  window.cityflows = {
    metrics: () => engine().metrics(),
    hash: () => engine().hash(),
    inspect: (id) => engine().inspect(id),
    // The store drops a command while another runs (`perform`); a scripted step right after a
    // click (Restart, Step) waits for it instead of vanishing (TASK-115 made clicks fast).
    step: async (steps) => {
      while (useAppStore.getState().busy) await new Promise((resolve) => setTimeout(resolve, 10));
      return useAppStore.getState().control('step', steps);
    },
    movementId: (index) => useAppStore.getState().session!.loadedCompiled.movements[index]!.id,
    generatedHashes: async (options) => {
      const [{ generateStreets }, { roundedCityJson }, { makeGeneratedCity }, { sha256 }] =
        await Promise.all([
          import('./citygen/streets'),
          import('./importers/generated'),
          import('./ui/new-city/city'),
          import('./project/hash'),
        ]);
      const encode = (text: string) => new TextEncoder().encode(text);
      const result = makeGeneratedCity(options);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
      return {
        xml: await sha256(encode(generateStreets(options))),
        city: await sha256(encode(JSON.stringify(result.city))),
        cityRounded: await sha256(encode(roundedCityJson(result.city))),
      };
    },
    openGenerated: async (options) => {
      const [{ makeGeneratedCity }, { defaultScenario }] = await Promise.all([
        import('./ui/new-city/city'),
        import('./fixtures/scenarios'),
      ]);
      const result = makeGeneratedCity(options);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
      const scenario = defaultScenario('grid5x5');
      scenario.id = 'generated';
      scenario.name = result.city.name;
      while (useAppStore.getState().busy) await new Promise((resolve) => setTimeout(resolve, 10));
      await useAppStore.getState().loadProject({ city: result.city, scenarios: [scenario] });
    },
    openOsm: async (xml, bbox, name, themes) => {
      const [{ importOsm }, { defaultScenario }] = await Promise.all([
        import('./importers/osm'),
        import('./fixtures/scenarios'),
      ]);
      const result = importOsm(xml, { importerVersion: '1', bbox, context: true, terrain: false });
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
      result.city.name = name;
      if (themes && result.city.context) result.city.context.themes = 'tagged';
      const scenario = defaultScenario('grid5x5');
      scenario.id = 'reference';
      scenario.name = name;
      scenario.demand.personsPerResident = 0;
      while (useAppStore.getState().busy) await new Promise((resolve) => setTimeout(resolve, 10));
      await useAppStore.getState().loadProject({ city: result.city, scenarios: [scenario] });
      while (useAppStore.getState().opening)
        await new Promise((resolve) => setTimeout(resolve, 30));
    },
    setModelStyle: (fields) =>
      Promise.all([import('./ui/lighting-store'), import('./render/lighting')]).then(
        ([{ useVisual }, { parseVisual, restyle }]) => {
          const { visual, quality } = useVisual.getState();
          const model = visual.style === 'model' ? visual : restyle(visual, 'model', quality);
          useVisual.setState({ visual: parseVisual({ ...model, ...fields, style: 'model' }) });
        },
      ),
  };
}

// TASK-198: Freiburg opens by default; `?city=<id>` opens another bundled city by its id. TASK-527:
// a build without test layouts opens Freiburg for one of them.
const query = new URLSearchParams(location.search);
const city = query.get('city') ?? undefined;
// TASK-547: `?lab=buildings` is the Building lab, a lazy chunk of every build, linked from nowhere.
// TASK-556: `?lab=generation` is the Generation lab, another, linked from the Building lab.
const labName = query.get('lab');
const lab = labName === 'buildings' || labName === 'generation';
const hidden = !featureEnabled('testLayouts') && scenarios.some(({ id }) => id === city);
// TASK-545: dev and test builds open a specimen town of the Model city's rules,
// `?city=specimen-<region>` (dev/specimen); no other build carries it.
if ((import.meta.env.DEV || import.meta.env.MODE === 'test') && city?.startsWith('specimen-'))
  void import('../dev/specimen/open')
    .then(({ openSpecimen }) => openSpecimen(city.slice('specimen-'.length)))
    .catch((error: unknown) => useAppStore.getState().reportError(error));
// TASK-589: dev and test builds open the LiDAR city and its surveys with the debug view on,
// `?city=lidar&debug` (dev/lidar: the files named in the git-ignored lidar-data/view.json).
else if ((import.meta.env.DEV || import.meta.env.MODE === 'test') && city === 'lidar')
  void import('../dev/lidar/open')
    .then(({ openLidarLink }) => openLidarLink(location.search))
    .catch((error: unknown) => useAppStore.getState().reportError(error));
// The lab opens its own town.
else if (!lab) void useAppStore.getState().open(hidden ? undefined : city);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {lab ? (
      <Suspense>{labName === 'generation' ? <GenerationLab /> : <BuildingLab />}</Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
