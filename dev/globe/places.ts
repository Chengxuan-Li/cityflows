// Prototype (not for main): the test places and a ready-made region.
export const places = [
  { name: 'Freiburg, old town', lon: 7.8522, lat: 47.9959 },
  { name: 'Colmar, centre', lon: 7.3579, lat: 48.0772 },
  { name: 'Village: Burkheim am Kaiserstuhl', lon: 7.5967, lat: 48.1009 },
  { name: 'Farmland: Rhine plain near Rustenhart', lon: 7.455, lat: 47.925 },
  { name: 'Mountain valley: Lauterbrunnen', lon: 7.9089, lat: 46.5936 },
  { name: 'Coast: Saint-Malo', lon: -2.0257, lat: 48.6493 },
  { name: 'Africa: Stone Town, Zanzibar', lon: 39.1921, lat: -6.1622 },
  { name: 'Asia: Bhaktapur, Nepal', lon: 85.4279, lat: 27.6722 },
  { name: 'South America: Cusco, Peru', lon: -71.9785, lat: -13.5167 },
];

export const regions: { id: string; name: string; polygon: [number, number][] }[] = [
  {
    id: 'alsace',
    // Drawn by hand along the Rhine and the Vosges crest: a rough outline, not a boundary.
    name: 'Left bank of the Upper Rhine (rough)',
    polygon: [
      [7.589, 47.59],
      [7.52, 47.7],
      [7.565, 47.9],
      [7.57, 48.005],
      [7.566, 48.032],
      [7.571, 48.06],
      [7.6, 48.12],
      [7.67, 48.22],
      [7.75, 48.4],
      [7.8, 48.58],
      [8.0, 48.78],
      [8.23, 48.97],
      [7.6, 49.05],
      [7.05, 49.12],
      [6.95, 48.9],
      [7.1, 48.5],
      [7.0, 48.1],
      [6.85, 47.85],
      [7.0, 47.5],
      [7.4, 47.43],
    ],
  },
];
