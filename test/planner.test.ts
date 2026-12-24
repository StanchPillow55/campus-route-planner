import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { CAMPUS_PLACES, getPlaceById, searchPlaces } from '../src/data/campus.ts'
import { runDemoTool } from '../src/lib/registerTools.ts'
import { draftCampusRoute, haversineMeters } from '../src/lib/routing.ts'
import { useTripStore } from '../src/store/tripStore.ts'
import type { TripConstraints } from '../src/types.ts'

const initial = useTripStore.getInitialState()
beforeEach(() => useTripStore.setState(initial, true))
const state = () => useTripStore.getState()

const trip: TripConstraints = {
  startId: 'student-union',
  destinationId: 'engineering',
  availableMinutes: 45,
  needs: ['coffee', 'printing', 'study'],
}

test('the README demo fits in 45 minutes and visits one place per need', () => {
  const route = draftCampusRoute(trip)
  assert.deepEqual([route.walkingMinutes, route.taskMinutes, route.totalMinutes], [7, 23, 30]) // as in docs/VIDEO_PITCH.md
  assert.equal(route.fitsInTime, true)
  assert.equal(route.stops[0].placeId, 'student-union')
  assert.equal(route.stops.at(-1)?.placeId, 'engineering')
  assert.deepEqual(route.stops.slice(1, -1).map((s) => s.category).sort(), ['coffee', 'printing', 'study'])
})

test('drafting is deterministic and totals add up, for every pair of places', () => {
  for (const start of CAMPUS_PLACES) {
    for (const destination of CAMPUS_PLACES) {
      if (start === destination) continue
      const request = { ...trip, startId: start.id, destinationId: destination.id, needs: ['food', ...trip.needs] as TripConstraints['needs'] }
      const route = draftCampusRoute(request)
      assert.deepEqual(route.stops, draftCampusRoute(request).stops)
      assert.equal(route.totalMinutes, route.walkingMinutes + route.taskMinutes)
      assert.equal(new Set(route.stops.map((s) => s.placeId)).size, route.stops.length)
    }
  }
})

test('a plan that is too long, or misses a need, says so', () => {
  const late = draftCampusRoute({ ...trip, availableMinutes: 10 })
  assert.equal(late.fitsInTime, false)
  assert.match(late.rationale, /30 min versus 10 min/)
  const unmet = draftCampusRoute({ ...trip, startId: 'spartan-print', destinationId: 'tower-hall-print' })
  assert.match(unmet.rationale, /No other place offers: printing/)
})

test('bad places are refused', () => {
  assert.throws(() => draftCampusRoute({ ...trip, startId: 'nowhere' }), /not found/)
  assert.throws(() => draftCampusRoute({ ...trip, destinationId: trip.startId }), /must be different/)
})

test('the Google link has every stop; the Apple link has both ends', () => {
  const route = draftCampusRoute(trip)
  const google = new URL(route.googleMapsUrl).searchParams
  assert.equal(google.get('travelmode'), 'walking')
  assert.equal(google.get('waypoints')?.split('|').length, 3)
  assert.equal(new URL(route.appleMapsUrl).searchParams.get('daddr'), '37.3371,-121.8819')
})

test('distance is right for a known pair', () => {
  assert.ok(Math.abs(haversineMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) - 111195) < 1)
})

test('search filters by text and category, within its limits', () => {
  assert.deepEqual(searchPlaces({ query: 'PRINT', category: 'printing' }).map((p) => p.id), ['spartan-print', 'tower-hall-print'])
  assert.equal(searchPlaces({ limit: -3 }).length, 1)
  assert.equal(searchPlaces({ limit: 99 }).length, CAMPUS_PLACES.length)
})

test('agents can only propose; a person approves', async () => {
  assert.equal(state().approveRoute().ok, false)
  const drafted = (await runDemoTool('draft_campus_route')) as { status: string; approvalRequired: boolean }
  assert.deepEqual([drafted.status, drafted.approvalRequired, state().status], ['proposed', true, 'proposed'])
  assert.equal(state().approveRoute().ok, true)
  assert.equal(state().status, 'approved')
  await runDemoTool('draft_campus_route') // a new draft needs a new approval
  assert.equal(state().status, 'proposed')
})

test('changing the trip drops the plan, proposed or approved', () => {
  state().draftRoute()
  state().setStartId('bbc')
  assert.deepEqual([state().route, state().status], [null, 'idle'])
  assert.equal(state().approveRoute().ok, false)
  state().draftRoute()
  state().approveRoute()
  state().toggleNeed('food')
  assert.deepEqual([state().route, state().status], [null, 'idle'])
})

test('tools read the form, draft when needed, and log every call', async () => {
  const context = (await runDemoTool('get_trip_context')) as { constraints: TripConstraints }
  assert.deepEqual(context.constraints, trip)
  const links = (await runDemoTool('get_walking_directions')) as { googleMapsUrl: string; stopNames: string[] }
  assert.match(links.googleMapsUrl, /^https:\/\/www\.google\.com\/maps\/dir/)
  assert.equal(links.stopNames[0], getPlaceById(trip.startId)?.name)
  assert.deepEqual(state().agentLog.map((e) => [e.tool, e.status]), [['get_walking_directions', 'ok'], ['get_trip_context', 'ok']])
})

test('tools refuse bad input, log the error and leave the plan alone', async () => {
  for (const [args, message] of [
    [{ startId: 'nowhere' }, /Unknown startId/],
    [{ availableMinutes: 500 }, /between 5 and 180/],
    [{ needs: ['coffee', 'nap'] }, /Unknown needs: nap/],
  ] as const) {
    await assert.rejects(runDemoTool('draft_campus_route', args), message)
    assert.equal(state().agentLog[0].status, 'error')
  }
  assert.equal(state().route, null)
  await assert.rejects(runDemoTool('get_walking_directions', { redraftIfMissing: false }), /No route/)
})
