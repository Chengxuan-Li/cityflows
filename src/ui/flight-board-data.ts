import { createContext, useContext } from 'react';
import type { FlightBoard } from '../sim/flight-operations';

export const flightBoardContext = createContext<FlightBoard | null>(null);
export const useFlightBoard = () => useContext(flightBoardContext);

export { aircraftStateLabels } from '../render/vehicle-describe';
