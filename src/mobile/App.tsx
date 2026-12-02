import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { RegionSource, type Region } from '../pack/catalog';
import { InstalledRegions, toNetwork } from '../pack/installed';
import { FieldLog, forRegion, type Observation } from '../field/observations';
import { active, profiles } from '../rules/passability';
import { begin, preview, relocate, resume, type Guidance } from '../journey/session';
import { basisFor, findMeetings, laterArrival } from '../journey/meeting';
import type { Route, RouteResult } from '../journey/route';
import { RegionMap, type OverlayRoute } from './RegionMap';

const source = new RegionSource();
const installed = new InstalledRegions(AsyncStorage);
const field = new FieldLog(AsyncStorage);
const minute = 60_000;
const demoStart = Date.UTC(2025, 5, 16, 10);
const personColors = ['#09664f', '#8a3fa0'] as const;
type Mode = 'solo' | 'meet';

function Action({ label, onPress, selected, disabled, primary }: {
  label: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled }}
      onPress={onPress} disabled={disabled}
      style={({ pressed }) => [styles.action, (selected || primary) && styles.chosen,
        disabled && styles.disabled, pressed && styles.pressed]}>
      <Text style={[styles.actionText, (selected || primary) && styles.chosenText]}>{label}</Text>
    </Pressable>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.card}><Text accessibilityRole="header" style={styles.heading}>{title}</Text>{children}</View>;
}

function RouteDetails({ result, region }: { result: RouteResult; region: Region }) {
  if (result.kind === 'unavailable') {
    const message = {
      location: 'Position unavailable. Use a usable location sample to resume.',
      'blocked-position': 'Stopped at the current segment. No allowed way off this segment is confirmed.',
      disconnected: 'No route meets the selected conditions.',
    }[result.cause];
    return <View style={styles.stack}>
      <Text accessibilityLiveRegion="polite" style={styles.warning}>{message}</Text>
      {result.blocked.map(({ arc, reasons }) => (
        <Text key={arc.edge.id + '/' + arc.direction} style={styles.body}>
          {arc.edge.name} toward {region.places.find(place => place.id === arc.to)?.name ?? arc.to}
          {' · '}{reasons.map(reason => reason.message).join(' ')}
        </Text>
      ))}
    </View>;
  }
  return <View style={styles.stack}>
    <Text accessibilityLiveRegion="polite" style={styles.summary}>
      {result.legs.length ? Math.round(result.metres) + ' m remaining' : 'At the destination'}
    </Text>
    {result.legs.map(({ arc, metres, fromFraction }, i) => (
      <View key={arc.edge.id + '/' + i} style={styles.leg}>
        <Text style={styles.label}>{arc.edge.name} · {Math.round(metres)} m</Text>
        <Text style={styles.body}>
          {fromFraction > 0 && fromFraction < 1 ? 'From current position toward ' : 'Toward '}
          {region.places.find(place => place.id === arc.to)?.name ?? arc.to}
          {' · grade '}{arc.slope}% · {arc.edge.surface}
        </Text>
        <Text style={styles.muted}>
          {arc.edge.crossing === 'none' ? 'Path' : arc.edge.crossing === 'signal' ? 'Signal crossing' : 'Marked crossing'}
          {' · survey '}{arc.edge.surveyedOn}
        </Text>
      </View>
    ))}
  </View>;
}

function PersonRoute({ route, region, observations, at, color }: {
  route: Route;
  region: Region;
  observations: readonly Observation[];
  at: number;
  color: string;
}) {
  const legs = basisFor(route, observations, at);
  return <View style={styles.stack}>
    <View style={styles.row}>
      <View style={[styles.swatch, { backgroundColor: color }]} accessibilityLabel="Route colour" />
      <Text style={styles.label}>
        {route.legs.length ? Math.round(route.metres) + ' m' : 'At the meeting point'}
        {' · '}{route.profile.label}
      </Text>
    </View>
    {legs.map(({ leg, basis }, index) => {
      const from = leg.fromFraction > 0 && leg.fromFraction < 1;
      const to = region.places.find(place => place.id === leg.arc.to)?.name ?? leg.arc.to;
      return <View key={leg.arc.edge.id + '/' + index} style={styles.leg}>
        <Text style={styles.label}>{leg.arc.edge.name} · {Math.round(leg.metres)} m</Text>
        <Text style={styles.body}>
          {from ? 'From current position toward ' : 'Toward '}{to}
          {' · grade '}{leg.arc.slope}% · {leg.arc.edge.surface}
        </Text>
        {basis.map((line, i) => <Text key={i} style={styles.muted}>• {line}</Text>)}
      </View>;
    })}
    {legs.length === 0 && <Text style={styles.muted}>No walking legs; this person starts at the meeting point.</Text>}
  </View>;
}

export default function App() {
  const [regions, setRegions] = useState<Region[]>([]);
  const [records, setRecords] = useState<Observation[]>([]);
  const [regionId, setRegionId] = useState('');
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(true);
  const [storageReady, setStorageReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [origin, setOrigin] = useState('');
  const [destination, setDestination] = useState('');
  const [profileId, setProfileId] = useState(profiles[0]!.id);
  const [mode, setMode] = useState<Mode>('solo');
  const [meetFromA, setMeetFromA] = useState('');
  const [meetFromB, setMeetFromB] = useState('');
  const [meetProfileA, setMeetProfileA] = useState(profiles[1]!.id);
  const [meetProfileB, setMeetProfileB] = useState(profiles[0]!.id);
  const [meetChoiceId, setMeetChoiceId] = useState('');
  const [meetDetail, setMeetDetail] = useState<0 | 1 | null>(null);
  const [guidance, setGuidance] = useState<Guidance | null>(null);
  const [at, setAt] = useState(demoStart);
  const [edgeId, setEdgeId] = useState('');
  const [note, setNote] = useState('');
  const [windowMinutes, setWindowMinutes] = useState(30);
  const writeInProgress = useRef(false);

  const region = regions.find(item => item.id === regionId);
  const network = region && toNetwork(region);
  const profile = profiles.find(item => item.id === profileId) ?? profiles[0]!;
  const destinations = region?.places.filter(place => place.destination) ?? [];
  const observations = region ? forRegion(records, region) : [];
  const activeIds = new Set(observations.filter(row => active(row, at)).map(row => row.edgeId));
  const result = region && network ? (
    guidance ? resume(region, network, guidance, profile, records, at) :
      origin && destination ? preview(region, network, origin, destination, profile, records, at) : undefined
  ) : undefined;

  const meetProfileAObj = profiles.find(item => item.id === meetProfileA) ?? profiles[0]!;
  const meetProfileBObj = profiles.find(item => item.id === meetProfileB) ?? profiles[0]!;
  const meetings = region && network && meetFromA && meetFromB && meetFromA !== meetFromB ? findMeetings(network, {
    regionId: region.id, revision: region.revision,
    travelers: [
      { label: 'A', origin: { kind: 'place', placeId: meetFromA }, profile: meetProfileAObj },
      { label: 'B', origin: { kind: 'place', placeId: meetFromB }, profile: meetProfileBObj },
    ],
    observations: records, at,
  }) : [];
  const meetChoice = meetings.find(candidate => candidate.place.id === meetChoiceId) ?? meetings[0];
  const meetLater = meetChoice ? laterArrival(meetChoice) : null;
  const meetRoutes: OverlayRoute[] = meetChoice
    ? meetChoice.routes.map((route, index) => ({ route, color: personColors[index]! })) : [];

  function selectRegion(next?: Region) {
    const places = next?.places.filter(place => place.destination) ?? [];
    setRegionId(next?.id ?? '');
    setOrigin(places[0]?.id ?? '');
    setDestination(places[1]?.id ?? '');
    setMeetFromA(places[0]?.id ?? '');
    setMeetFromB(places[1]?.id ?? '');
    setMeetChoiceId('');
    setMeetDetail(null);
    setMode('solo');
    setEdgeId(next?.segments[0]?.id ?? '');
    setNote('');
    setGuidance(null);
  }

  useEffect(() => {
    let live = true;
    Promise.all([installed.read(), field.read()]).then(([storedRegions, storedRecords]) => {
      if (!live) return;
      setRegions(storedRegions);
      setRecords(storedRecords);
      selectRegion(storedRegions[0]);
      setStorageReady(true);
    }).catch(error => {
      if (live) setNotice(String(error.message ?? error));
    }).finally(() => {
      if (live) setBusy(false);
    });
    return () => { live = false; };
  }, []);

  async function write(operation: () => Promise<void>) {
    if (writeInProgress.current || !storageReady) return;
    writeInProgress.current = true;
    setBusy(true);
    setNotice('');
    try {
      await operation();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Device storage is unavailable.');
    } finally {
      setBusy(false);
      writeInProgress.current = false;
    }
  }

  function download(id: string) {
    if (offline) return;
    void write(async () => {
      const next = await installed.download(source, id);
      setRegions(next);
      if (!regionId) selectRegion(next.find(item => item.id === id));
      setNotice('Region saved to this device.');
    });
  }

  function remove(id: string) {
    if (guidance?.regionId === id) return;
    void write(async () => {
      const next = await installed.remove(id);
      setRegions(next);
      if (id === regionId) selectRegion(next[0]);
      setNotice('Region removed from this device.');
    });
  }

  function addObservation() {
    if (!region) return;
    void write(async () => {
      const next = await field.add(region, { edgeId, note, startsAt: at, endsAt: at + windowMinutes * minute });
      setRecords(next);
      setNote('');
      setNotice('Closure saved on this device.');
    });
  }

  function withdraw(id: string) {
    void write(async () => {
      setRecords(await field.withdraw(id));
      setNotice('Closure withdrawn.');
    });
  }

  const position = guidance?.position;
  const positionName = position?.kind === 'place' ? network?.places.get(position.placeId)?.name :
    position?.kind === 'segment' ? network?.segments.get(position.edgeId)?.name +
      ' · ' + Math.round(position.fraction * 100) + '% from mapped start' : 'Unconfirmed location';

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.brand}>TrailKind</Text>
          <Text style={styles.subtitle}>Offline accessible walks</Text>
          <Text style={styles.headerStatus}>{offline ? 'Offline mode' : 'Sample catalogue available'}</Text>
        </View>
        <View style={styles.content}>
          <Card title="Offline areas">
            <Text style={styles.body}>The sample catalogue uses synthetic maps. Saved areas and closures stay on this device.</Text>
            <Action label={offline ? 'Reconnect catalogue' : 'Work offline'} selected={offline} onPress={() => setOffline(!offline)} />
            {source.list().map(entry => {
              const local = regions.find(item => item.id === entry.id);
              return <View style={styles.region} key={entry.id}>
                <View style={styles.stack}>
                  <Text style={styles.label}>{entry.name}</Text>
                  <Text style={styles.muted}>{local ? 'Saved · revision ' + local.revision : 'Not downloaded'}</Text>
                </View>
                <View style={styles.row}>
                  {local ? <>
                    <Action label={regionId === local.id ? 'Area selected' : 'Open area'}
                      selected={regionId === local.id} disabled={busy || guidance !== null}
                      onPress={() => selectRegion(local)} />
                    <Action label="Remove area" disabled={busy || guidance?.regionId === local.id}
                      onPress={() => remove(local.id)} />
                    {entry.revision > local.revision && <Action label="Update area" disabled={offline || busy || guidance !== null}
                      onPress={() => download(entry.id)} />}
                  </> : <Action label="Download area" primary disabled={offline || busy || !storageReady}
                    onPress={() => download(entry.id)} />}
                </View>
              </View>;
            })}
          </Card>
          {(busy || notice) && <Text accessibilityLiveRegion="polite" style={styles.body}>
            {busy ? 'Reading or saving device data…' : notice}
          </Text>}
          {region && network && <>
            <Card title={region.name + ' map'}>
              <View style={styles.row}>
                <Action label="Plan a walk" selected={mode === 'solo'} disabled={busy}
                  onPress={() => { setMode('solo'); setMeetDetail(null); }} />
                <Action label="Meet up" selected={mode === 'meet'} disabled={busy}
                  onPress={() => { setMode('meet'); setMeetDetail(null); }} />
              </View>
              <RegionMap network={network}
                route={mode === 'solo' && result?.kind === 'route' ? result : undefined}
                routes={mode === 'meet' ? meetRoutes : undefined}
                meeting={mode === 'meet' ? meetChoice?.place : undefined}
                position={mode === 'solo' ? position : undefined}
                blocked={activeIds} />
              <View style={styles.row}>
                <Text style={styles.muted}>{mode === 'meet'
                  ? 'Green and violet routes · ring at meeting point · dashed closure'
                  : 'Green route · blue location · dashed closure'}</Text>
                <Text style={styles.muted}>{new Date(at).toISOString().slice(11, 16)} UTC sample time</Text>
              </View>
              <Action label="Advance sample clock by 15 minutes" disabled={busy} onPress={() => setAt(at + 15 * minute)} />
            </Card>
            {mode === 'meet' ? <Card title="Meet at a midpoint">
              <Text style={styles.body}>
                The two people start at different places. Each route is planned with that person's own access profile,
                and a point is only offered when both people have a legal route and can stop there.
              </Text>
              <Text style={styles.label}>Person A starts at</Text>
              <View style={styles.row}>{region.places.map(place =>
                <Action key={place.id} label={place.name} selected={meetFromA === place.id} disabled={busy}
                  onPress={() => { setMeetFromA(place.id); setMeetChoiceId(''); setMeetDetail(null); }} />)}</View>
              <Text style={styles.label}>Person A profile</Text>
              <View style={styles.row}>{profiles.map(item =>
                <Action key={item.id} label={item.label} selected={item.id === meetProfileA} disabled={busy}
                  onPress={() => { setMeetProfileA(item.id); setMeetChoiceId(''); setMeetDetail(null); }} />)}</View>
              <Text style={styles.label}>Person B starts at</Text>
              <View style={styles.row}>{region.places.map(place =>
                <Action key={place.id} label={place.name} selected={meetFromB === place.id} disabled={busy}
                  onPress={() => { setMeetFromB(place.id); setMeetChoiceId(''); setMeetDetail(null); }} />)}</View>
              <Text style={styles.label}>Person B profile</Text>
              <View style={styles.row}>{profiles.map(item =>
                <Action key={item.id} label={item.label} selected={item.id === meetProfileB} disabled={busy}
                  onPress={() => { setMeetProfileB(item.id); setMeetChoiceId(''); setMeetDetail(null); }} />)}</View>
              {meetFromA && meetFromB && meetFromA === meetFromB &&
                <Text style={styles.warning}>Choose two different starting places.</Text>}
              {meetFromA && meetFromB && meetFromA !== meetFromB && meetings.length === 0 &&
                <Text accessibilityLiveRegion="polite" style={styles.warning}>
                  No meeting point is reachable by both people under the current conditions.
                </Text>}
              {meetChoice && <>
                <Text style={styles.summary}>Best meeting point · {meetChoice.place.name}</Text>
                <Text style={styles.body}>
                  Person A arrives in {meetChoice.arrivalsMinutes[0]!.toFixed(1)} min ·{' '}
                  Person B arrives in {meetChoice.arrivalsMinutes[1]!.toFixed(1)} min
                </Text>
                <Text style={styles.muted}>
                  {meetLater
                    ? 'Later arrival ' + meetLater.minutes.toFixed(1) + ' min (Person ' + (meetLater.index === 0 ? 'A' : 'B') + ')'
                    : 'Both arrive together'} · total distance {Math.round(meetChoice.totalMetres)} m
                  {' · ranked by later arrival, then total distance'}
                </Text>
                <Text style={styles.label}>Other options</Text>
                <View style={styles.row}>{meetings.map(candidate =>
                  <Action key={candidate.place.id}
                    label={candidate.place.name + ' · later ' + candidate.latestMinutes.toFixed(1) + ' min · ' +
                      Math.round(candidate.totalMetres) + ' m'}
                    selected={candidate.place.id === meetChoice.place.id} disabled={busy}
                    onPress={() => { setMeetChoiceId(candidate.place.id); setMeetDetail(null); }} />)}</View>
                <View style={styles.row}>
                  <Action label="Person A route" selected={meetDetail === 0} disabled={busy}
                    onPress={() => setMeetDetail(meetDetail === 0 ? null : 0)} />
                  <Action label="Person B route" selected={meetDetail === 1} disabled={busy}
                    onPress={() => setMeetDetail(meetDetail === 1 ? null : 1)} />
                </View>
                {meetDetail !== null && <Card title={'Person ' + (meetDetail === 0 ? 'A' : 'B') + ' route to ' + meetChoice.place.name}>
                  <Text style={styles.muted}>
                    From {network.places.get(meetDetail === 0 ? meetFromA : meetFromB)?.name ?? 'start'}
                    {' · '}profile {meetDetail === 0 ? meetProfileAObj.label : meetProfileBObj.label}
                  </Text>
                  <PersonRoute route={meetChoice.routes[meetDetail]} region={region}
                    observations={observations} at={at} color={personColors[meetDetail]!} />
                </Card>}
              </>}
            </Card> : <Card title={guidance ? 'Active walk' : 'Plan a walk'}>
              {guidance ? <View style={styles.stack}>
                <Text style={styles.label}>{'To ' + (network.places.get(guidance.destination)?.name ?? guidance.destination)}</Text>
                <Text accessibilityLiveRegion="polite" style={styles.body}>{positionName}</Text>
              </View> : <>
                <Text style={styles.label}>From</Text>
                <View style={styles.row}>{destinations.map(place =>
                  <Action key={place.id} label={place.name} selected={origin === place.id} disabled={busy}
                    onPress={() => setOrigin(place.id)} />)}</View>
                <Text style={styles.label}>To</Text>
                <View style={styles.row}>{destinations.map(place =>
                  <Action key={place.id} label={place.name} selected={destination === place.id} disabled={busy}
                    onPress={() => setDestination(place.id)} />)}</View>
              </>}
              <Text style={styles.label}>Access profile</Text>
              <View style={styles.row}>{profiles.map(item =>
                <Action key={item.id} label={item.label} selected={item.id === profileId} disabled={busy}
                  onPress={() => setProfileId(item.id)} />)}</View>
              {result && <RouteDetails result={result} region={region} />}
              {guidance ? <Action label="End walk" disabled={busy} onPress={() => setGuidance(null)} /> :
                result?.kind === 'route' && result.legs.length > 0 &&
                <Action label="Start walk" primary disabled={busy} onPress={() => setGuidance(begin(result))} />}
            </Card>}
            {guidance && <Card title="Location samples">
              <Text style={styles.body}>Select a junction or a measured point on a segment. Routing starts from the projected position.</Text>
              <View style={styles.row}>{region.places.map(place =>
                <Action key={place.id} label={place.name} disabled={busy}
                  onPress={() => setGuidance(relocate(network, guidance, { x: place.x, y: place.y, accuracy: 3 }))} />)}</View>
              <View style={styles.row}>
                {region.segments.map(edge => {
                  const a = network.places.get(edge.from);
                  const b = network.places.get(edge.to);
                  if (!a || !b) return null;
                  return <Action key={edge.id} label={'Midpoint · ' + edge.name} disabled={busy}
                    onPress={() => setGuidance(relocate(network, guidance,
                      { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, accuracy: 3 }))} />;
                })}
                <Action label="Location unavailable" disabled={busy}
                  onPress={() => setGuidance(relocate(network, guidance, { x: 0, y: 0, accuracy: 90 }))} />
              </View>
            </Card>}
            <Card title="Field closures">
              <Text style={styles.body}>Choose a local segment and record when it becomes impassable.</Text>
              <View style={styles.row}>{region.segments.map(edge =>
                <Action key={edge.id} label={edge.name} selected={edgeId === edge.id} disabled={busy}
                  onPress={() => setEdgeId(edge.id)} />)}</View>
              <TextInput accessibilityLabel="Closure reason" placeholder="Closure reason" placeholderTextColor="#596b62"
                style={styles.input} value={note} onChangeText={setNote} editable={!busy} maxLength={160} />
              <View style={styles.row}>{[15, 30, 60].map(duration =>
                <Action key={duration} label={duration + ' min'} selected={windowMinutes === duration} disabled={busy}
                  onPress={() => setWindowMinutes(duration)} />)}</View>
              <Action label="Record closure" primary disabled={busy || !note.trim() || !edgeId} onPress={addObservation} />
              {observations.map(row => (
                <View key={row.id} style={styles.leg}>
                  <Text style={styles.label}>{network.segments.get(row.edgeId)?.name ?? row.edgeId} · {row.note}</Text>
                  <Text style={styles.muted}>
                    {active(row, at) ? 'Active' : at < row.startsAt ? 'Scheduled' : 'Expired'} · through{' '}
                    {new Date(row.endsAt).toISOString().slice(11, 16)} UTC
                  </Text>
                  <Action label="Withdraw closure" disabled={busy} onPress={() => withdraw(row.id)} />
                </View>
              ))}
            </Card>
          </>}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f6ef' },
  page: { width: '100%', maxWidth: 660, alignSelf: 'center', paddingBottom: 36 },
  header: { backgroundColor: '#154838', padding: 24, paddingTop: 34, gap: 5 },
  brand: { fontSize: 34, fontWeight: '800', letterSpacing: -1, color: '#f5f9ea' },
  subtitle: { color: '#e2edde', fontSize: 16 },
  headerStatus: { marginTop: 10, fontSize: 14, fontWeight: '700', color: '#e0f2ae' },
  content: { padding: 14, gap: 12 },
  card: { backgroundColor: '#fff', borderColor: '#dbe4d9', borderWidth: 1,
    borderRadius: 16, padding: 15, gap: 10 },
  heading: { color: '#163b2e', fontWeight: '800', fontSize: 20 },
  body: { fontSize: 15, lineHeight: 21, color: '#253c32' },
  label: { fontSize: 15, fontWeight: '700', color: '#172e25' },
  muted: { color: '#456054', fontSize: 13, lineHeight: 18 },
  region: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingTop: 10, gap: 7 },
  stack: { gap: 5 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  action: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start',
    borderRadius: 10, backgroundColor: '#eaf0e5', borderColor: '#d7e3d4',
    borderWidth: 1, paddingHorizontal: 12, paddingVertical: 7 },
  chosen: { borderColor: '#1b5d47', backgroundColor: '#1b5d47' },
  actionText: { fontSize: 14, fontWeight: '600', color: '#193d30' },
  chosenText: { color: '#fff' },
  disabled: { opacity: 0.48 },
  pressed: { opacity: 0.75 },
  summary: { fontSize: 17, fontWeight: '800', color: '#165440' },
  warning: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: '#863a29' },
  leg: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingVertical: 8, gap: 3 },
  input: { padding: 10, borderColor: '#aebfb3', borderWidth: 1, borderRadius: 10,
    color: '#253c32', minHeight: 44, fontSize: 15 },
  swatch: { width: 26, height: 6, borderRadius: 3 },
});
