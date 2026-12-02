import type { Arc, Crossing, Surface } from '../graph/network';
import type { Observation } from '../field/observations';

export type Profile = {
  id: string;
  label: string;
  maxUphill: number;
  maxDownhill: number;
  allowLoose: boolean;
  signalOnly: boolean;
};

export const profiles: readonly Profile[] = [
  { id: 'wheelchair', label: 'Manual wheelchair', maxUphill: 6, maxDownhill: 7, allowLoose: false, signalOnly: true },
  { id: 'gentle', label: 'Gentler slopes', maxUphill: 4, maxDownhill: 5, allowLoose: false, signalOnly: true },
  { id: 'walker', label: 'Walking aid', maxUphill: 8, maxDownhill: 8, allowLoose: true, signalOnly: false },
];

export type BlockCode = 'break' | 'grade' | 'surface' | 'crossing' | 'observation';
export type Block = { code: BlockCode; message: string; observationId?: string };

export function active(observation: Observation, at: number): boolean {
  return observation.startsAt <= at && at < observation.endsAt;
}

export function passability(arc: Arc, profile: Profile, observations: readonly Observation[], at: number): Block[] {
  const { edge, slope } = arc;
  const blocks: Block[] = [];
  if (edge.broken) blocks.push({ code: 'break', message: 'A physical break interrupts this segment.' });
  if (slope > profile.maxUphill || -slope > profile.maxDownhill) {
    blocks.push({ code: 'grade', message: 'The grade in this direction exceeds the selected limit.' });
  }
  if (edge.surface === 'loose' && !profile.allowLoose) {
    blocks.push({ code: 'surface', message: 'The current profile excludes loose surfaces.' });
  }
  if (edge.crossing === 'marked' && profile.signalOnly) {
    blocks.push({ code: 'crossing', message: 'This crossing has no signal.' });
  }
  for (const observation of observations) {
    if (observation.edgeId === edge.id && active(observation, at)) {
      blocks.push({ code: 'observation', message: observation.note, observationId: observation.id });
    }
  }
  return blocks;
}

const surfaceLabel: Record<Surface, string> = { paved: 'Paved', firm: 'Firm', loose: 'Loose' };
const crossingLabel: Record<Crossing, string> = { none: 'No crossing', marked: 'Marked crossing', signal: 'Signal crossing' };

/**
 * Plain-language record of why an arc is legal for a given profile in the
 * direction of travel. This is the per-leg "basis" shown to each traveller; it
 * mirrors the hard restrictions in passability() but always returns the
 * applicable rule and the measured value rather than only failures.
 */
export function traversalBasis(arc: Arc, profile: Profile, observations: readonly Observation[],
                              at: number): string[] {
  const { edge, slope } = arc;
  const basis: string[] = [];
  basis.push(`${edge.direction === 'both' ? 'Two-way' : edge.direction === 'forward' ? 'Forward only' : 'Reverse only'}` +
    ` · travelling ${arc.direction}`);
  const direction = slope > 0 ? 'up' : slope < 0 ? 'down' : 'level';
  const limit = slope >= 0 ? profile.maxUphill : profile.maxDownhill;
  basis.push(`Grade ${Math.abs(slope)}% ${direction}, within ${profile.label} limit ${limit}%`);
  basis.push(`${surfaceLabel[edge.surface]} surface${edge.surface === 'loose' && profile.allowLoose ? ' allowed' : ''}`);
  basis.push(crossingLabel[edge.crossing] +
    (edge.crossing === 'marked' && profile.signalOnly ? ' (no signal)' : ''));
  const closures = observations.filter(row => row.edgeId === edge.id && active(row, at));
  basis.push(closures.length === 0 ? 'No active closure' :
    `Closed: ${closures.map(row => row.note).join('; ')}`);
  return basis;
}
