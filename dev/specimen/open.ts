import { defaultScenario } from '../../src/fixtures/scenarios';
import type { RoofRegion } from '../../src/render3d/roof-finish';
import { useAppStore } from '../../src/ui/store';
import { specimenRelations, specimenReport } from './labels';
import { specimenCity, specimenRegions } from './specimen';

// TASK-545: `?city=specimen-<region>` in dev and test builds (src/main.tsx) opens the region's
// specimen town; `window.cityflowsSpecimen` gives the board renderer its labels.

declare global {
  interface Window {
    cityflowsSpecimen?: {
      open(region: RoofRegion): Promise<void>;
      report(): ReturnType<typeof specimenReport>;
      relations(): ReturnType<typeof specimenRelations>;
      /** The trees off or on: the Model city's groves follow the Trees layer, which the Show
       * panel offers only where the map has trees. */
      trees(on: boolean): void;
    };
  }
}

const city = () => {
  const session = useAppStore.getState().session;
  if (!session) throw new Error('Open a specimen town first');
  return session.project.city;
};

export async function openSpecimen(region: string) {
  if (!specimenRegions.includes(region as RoofRegion))
    throw new Error(`No specimen town "${region}": ${specimenRegions.join(', ')}`);
  const town = specimenCity(region as RoofRegion);
  const scenario = defaultScenario('grid5x5');
  scenario.id = `specimen-${region}`;
  scenario.name = town.city.name;
  // No residents: the streets stay empty, so nothing stands in front of the facades.
  scenario.demand.personsPerResident = 0;
  window.cityflowsSpecimen = {
    open: openSpecimen,
    report: () => specimenReport(city()),
    relations: () => specimenRelations(city()),
    trees: (on) => useAppStore.getState().setLayers({ trees: on, streetTrees: on }),
  };
  await useAppStore.getState().loadProject({ city: town.city, scenarios: [scenario] });
}
