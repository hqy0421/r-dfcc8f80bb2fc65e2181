import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RegionSource } from '../src/pack/catalog';
import { toNetwork, validateRegion } from '../src/pack/installed';
import { Network, type Place, type Segment } from '../src/graph/network';
import { profiles } from '../src/rules/passability';
import type { Observation } from '../src/field/observations';
import { basisFor, findMeetings, laterArrival, type Traveler } from '../src/journey/meeting';
import type { Route } from '../src/journey/route';

const at = Date.UTC(2025, 5, 16, 10);
const wheelchair = profiles[0]!;
const gentle = profiles[1]!;
const walker = profiles[2]!;

function place(id: string): Place {
  return { id, name: id.toUpperCase(), x: 0, y: 0, destination: true };
}

function edge(id: string, from: string, to: string, metres: number,
              overrides: Partial<Segment> = {}): Segment {
  return { id, name: id, from, to, metres, slope: 0, direction: 'both', surface: 'paved',
    crossing: 'none', broken: false, surveyedOn: '2025-06-10', ...overrides };
}

function traveller(label: string, placeId: string, profile = wheelchair): Traveler {
  return { label, origin: { kind: 'place', placeId }, profile };
}

function path(result: Route): string[] {
  return result.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction);
}

function observation(regionId: string, revision: number, edgeId: string, note: string): Observation {
  return { id: note, regionId, revision, edgeId, note, startsAt: at - 1, endsAt: at + 900_000 };
}

test('ranking puts the shortest later arrival first, then the shorter total distance', () => {
  const network = new Network(
    ['a', 'b', 'late', 'detour', 'long', 'even'].map(place),
    [
      edge('a-late', 'a', 'late', 10), edge('b-late', 'b', 'late', 100),
      edge('a-detour', 'a', 'detour', 60), edge('b-detour', 'b', 'detour', 80),
      edge('a-long', 'a', 'long', 10), edge('b-long', 'b', 'long', 80),
      edge('a-even', 'a', 'even', 75), edge('b-even', 'b', 'even', 75),
    ],
  );
  const found = findMeetings(network, {
    regionId: 'r', revision: 1,
    travelers: [traveller('A', 'a'), traveller('B', 'b')], observations: [], at,
  });
  assert.deepEqual(found.map(row => row.place.id), ['even', 'long', 'detour', 'late']);
  assert.deepEqual(found.map(row => row.latestMinutes), [1, 80 / 75, 80 / 75, 100 / 75]);
  assert.deepEqual(found.map(row => row.totalMetres), [150, 90, 140, 110]);
  assert.equal(laterArrival(found[0]!), null);
  assert.deepEqual(laterArrival(found[3]!), { index: 1, minutes: 100 / 75 });
});

test('a place is only offered when both independent routes exist for it', () => {
  // Directed paths: only-a is reachable from a alone, shared from both.
  const network = new Network(
    ['a', 'b', 'shared', 'only-a'].map(place),
    [
      edge('a-shared', 'a', 'shared', 20, { direction: 'forward' }),
      edge('b-shared', 'b', 'shared', 30, { direction: 'forward' }),
      edge('a-only', 'a', 'only-a', 15, { direction: 'forward' }),
    ],
  );
  const found = findMeetings(network, {
    regionId: 'r', revision: 1,
    travelers: [traveller('A', 'a'), traveller('B', 'b')], observations: [], at,
  });
  assert.deepEqual(found.map(row => row.place.id), ['shared']);
  assert.equal(found[0]!.routes.length, 2);
});

test('each traveller keeps their own profile rules for the same meeting point', () => {
  // From b, 'marked' is reachable only over a marked crossing (walking aid only).
  // 'open' is reachable directly from both a and b. Directed edges keep b out of a.
  const network = new Network(
    ['a', 'b', 'marked', 'open'].map(place),
    [
      edge('a-marked', 'a', 'marked', 40, { direction: 'forward' }),
      edge('b-marked', 'b', 'marked', 20, { direction: 'forward', crossing: 'marked' }),
      edge('a-open', 'a', 'open', 40, { direction: 'forward' }),
      edge('b-open', 'b', 'open', 90, { direction: 'forward' }),
    ],
  );
  const request = (profile: typeof wheelchair) => findMeetings(network, {
    regionId: 'r', revision: 1,
    travelers: [traveller('A', 'a'), traveller('B', 'b', profile)], observations: [], at,
  });
  const manual = request(wheelchair);
  const walking = request(walker);
  assert.deepEqual(manual.map(row => row.place.id), ['open']);
  assert.deepEqual(walking.map(row => row.place.id), ['marked', 'open']);
  const marked = walking.find(row => row.place.id === 'marked')!;
  assert.deepEqual(path(marked.routes[1]!), ['b-marked/forward']);
  assert.deepEqual(path(marked.routes[0]!), ['a-marked/forward']);
});

test('a closure reroutes one traveller while leaving the other unchanged', () => {
  const network = new Network(
    ['a', 'b', 'm', 'x'].map(place),
    [
      edge('a-m', 'a', 'm', 50), edge('a-x', 'a', 'x', 40), edge('x-m', 'x', 'm', 40),
      edge('b-m', 'b', 'm', 20),
    ],
  );
  const request = (observations: Observation[]) => findMeetings(network, {
    regionId: 'r', revision: 1,
    travelers: [traveller('A', 'a'), traveller('B', 'b')], observations, at,
  });
  const before = request([]).find(row => row.place.id === 'm')!;
  const after = request([observation('r', 1, 'a-m', 'Path works')]).find(row => row.place.id === 'm')!;
  assert.deepEqual(path(before.routes[0]!), ['a-m/forward']);
  assert.deepEqual(path(after.routes[0]!), ['a-x/forward', 'x-m/forward']);
  assert.deepEqual(path(before.routes[1]!), path(after.routes[1]!));
  assert.ok(after.arrivalsMinutes[0] > before.arrivalsMinutes[0]);
  assert.equal(after.arrivalsMinutes[1], before.arrivalsMinutes[1]);
});

test('the basis for each leg records the profile limits and active closures', async () => {
  const region = validateRegion(await new RegionSource().fetch('riverside'));
  const network = toNetwork(region);
  const [row] = findMeetings(network, {
    regionId: region.id, revision: region.revision,
    travelers: [traveller('A', 'station'), traveller('B', 'library', gentle)],
    observations: [], at,
  });
  assert.ok(row);
  const scoped = basisFor(row.routes[0]!, [], at);
  assert.equal(scoped.length, row.routes[0]!.legs.length);
  assert.ok(scoped.every(leg => leg.basis.some(line => line.includes('Manual wheelchair limit'))));

  const firstEdge = row.routes[0]!.legs[0]!.arc.edge.id;
  const closed = basisFor(row.routes[0]!, [observation(region.id, region.revision, firstEdge, 'Barrier')], at);
  assert.ok(closed[0]!.basis.some(line => line === 'Closed: Barrier'));

  // Observations attached to another area revision are not read into the basis.
  const elsewhere = basisFor(row.routes[0]!, [observation(region.id, region.revision + 1, firstEdge, 'Old')], at);
  assert.ok(elsewhere.every(leg => leg.basis.includes('No active closure')));
});
