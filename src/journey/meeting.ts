import type { Network, Place } from '../graph/network';
import type { Observation } from '../field/observations';
import type { Position } from '../locate/project';
import { traversalBasis, type Profile } from '../rules/passability';
import { plan, type Leg, type Route } from './route';

/**
 * Access profiles carry no walking speed of their own, so arrivals are compared
 * at a shared reference pace. With the default pace, ordering by arrival is the
 * same as ordering by distance; callers may set a per-traveller pace when a
 * real speed is known.
 */
export const defaultPaceMetresPerMinute = 75;

export type Traveler = {
  label: string;
  origin: Position;
  profile: Profile;
  paceMetresPerMinute?: number;
};

export type MeetingCandidate = {
  place: Place;
  /** One independently planned route per traveller, in traveller order. */
  routes: [Route, Route];
  arrivalsMinutes: [number, number];
  /** The later of the two arrival times; the primary ranking value. */
  latestMinutes: number;
  totalMetres: number;
};

export type MeetingRequest = {
  regionId: string;
  revision: number;
  travelers: [Traveler, Traveler];
  observations: readonly Observation[];
  at: number;
  /**
   * Restrict which places may host a meeting. Defaults to every place node:
   * a meeting point is a fixed location both people can stop at, unlike a
   * fractional position partway along a segment.
   */
  isStayable?: (place: Place) => boolean;
};

const epsilon = 1e-9;

function paceFor(traveler: Traveler): number {
  const pace = traveler.paceMetresPerMinute ?? defaultPaceMetresPerMinute;
  return Number.isFinite(pace) && pace > 0 ? pace : defaultPaceMetresPerMinute;
}

/** Which traveller arrives later, or null when the two arrive together. */
export function laterArrival(candidate: MeetingCandidate): { index: 0 | 1; minutes: number } | null {
  const [first, second] = candidate.arrivalsMinutes;
  if (Math.abs(first - second) <= epsilon) return null;
  return first > second ? { index: 0, minutes: first } : { index: 1, minutes: second };
}

/**
 * Stayable places both travellers can reach with their own legal route.
 *
 * Each route is planned separately, so each person's grade limits, surface and
 * crossing rules apply only to them, and an active field closure may shut a
 * candidate for one traveller while leaving it open for the other. A place is
 * only offered when both routes exist.
 *
 * Ranking: the shortest later arrival wins (get the person who would arrive
 * last there sooner); equal later arrivals are broken by the shorter total
 * distance, then by place id for a stable result.
 *
 * A traveller's own starting place is never offered: the meeting point must be
 * walked to, so that person would otherwise have no route at all.
 */
export function findMeetings(network: Network, request: MeetingRequest): MeetingCandidate[] {
  const [first, second] = request.travelers;
  const observations = request.observations.filter(row =>
    row.regionId === request.regionId && row.revision === request.revision);
  const origins = new Set<string>();
  for (const traveler of request.travelers) {
    if (traveler.origin.kind === 'place') origins.add(traveler.origin.placeId);
  }
  const isStayable = request.isStayable ?? (() => true);

  const routeFor = (traveler: Traveler, destination: string): Route | undefined => {
    const result = plan(network, {
      regionId: request.regionId, revision: request.revision, origin: traveler.origin,
      destination, profile: traveler.profile, observations, at: request.at,
    });
    return result.kind === 'route' ? result : undefined;
  };

  const candidates: MeetingCandidate[] = [];
  for (const place of network.places.values()) {
    if (!isStayable(place) || origins.has(place.id)) continue;
    const firstRoute = routeFor(first, place.id);
    const secondRoute = routeFor(second, place.id);
    if (!firstRoute || !secondRoute) continue;
    const firstMinutes = firstRoute.metres / paceFor(first);
    const secondMinutes = secondRoute.metres / paceFor(second);
    candidates.push({
      place,
      routes: [firstRoute, secondRoute],
      arrivalsMinutes: [firstMinutes, secondMinutes],
      latestMinutes: Math.max(firstMinutes, secondMinutes),
      totalMetres: firstRoute.metres + secondRoute.metres,
    });
  }

  return candidates.sort((left, right) => {
    if (Math.abs(left.latestMinutes - right.latestMinutes) > epsilon) {
      return left.latestMinutes - right.latestMinutes;
    }
    if (left.totalMetres !== right.totalMetres) return left.totalMetres - right.totalMetres;
    return left.place.id < right.place.id ? -1 : left.place.id > right.place.id ? 1 : 0;
  });
}

export type LegBasis = { leg: Leg; basis: string[] };

/**
 * Per-leg passability basis for one traveller's route. The observations are
 * filtered to the route's own area revision before they are read, so a
 * candidate's basis never borrows a closure recorded against another area.
 */
export function basisFor(route: Route, observations: readonly Observation[], at: number): LegBasis[] {
  const scoped = observations.filter(row =>
    row.regionId === route.regionId && row.revision === route.revision);
  return route.legs.map(leg => ({ leg, basis: traversalBasis(leg.arc, route.profile, scoped, at) }));
}
