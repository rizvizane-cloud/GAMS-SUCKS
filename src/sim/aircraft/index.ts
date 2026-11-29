import type { AircraftId } from '../../aircraft/catalog';
import { ALBATROSS_W300 } from './albatross-w300';
import { CORVID_N200 } from './corvid-n200';
import { KESTREL_T70 } from './kestrel-t70';
import type { AirlinerData } from './types';

export type { AirlinerData } from './types';
export type AirlinerId = Exclude<AircraftId, 'sparrow-gs1'>;

export const AIRLINER_DATA: Record<AirlinerId, AirlinerData> = {
  'corvid-n200': CORVID_N200, 'albatross-w300': ALBATROSS_W300, 'kestrel-t70': KESTREL_T70,
};

export function airlinerData(id: AircraftId): AirlinerData {
  const d = (AIRLINER_DATA as Record<string, AirlinerData>)[id];
  if (!d) throw new Error(`no airliner data for ${id}`);
  return d;
}
