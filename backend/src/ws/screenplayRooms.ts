// Who has a screenplay open, and where: each open tab joins the screenplay's
// room and says which tab and text box it's in. Everyone in the room hears
// when the screenplay or its comments change, and who else is there.

import type { WebSocket } from 'ws';
import { getScreenplay } from '../services/screenplay/store';
import { accessTo } from '../services/screenplay/shares';
import { hasTab } from '../services/tabs';
import type { WsUser } from './auth';

interface Seat {
  ws: WebSocket;
  user: WsUser;
  /** One per browser tab, so the same person in two tabs shows once per tab. */
  clientId: string;
  tab: string;
  field: string | null;
}

const rooms = new Map<number, Map<string, Seat>>();

const send = (ws: WebSocket, data: unknown) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(data));
};

function presence(id: number) {
  const room = rooms.get(id);
  const people = [...(room?.values() ?? [])].map((s) => ({ clientId: s.clientId, userId: s.user.id, username: s.user.username, tab: s.tab, field: s.field }));
  for (const s of room?.values() ?? []) send(s.ws, { type: 'sp:presence', id, people });
}

/** Tell everyone in the room (optionally not the person who did it). */
export function notifyScreenplay(id: number, event: Record<string, unknown>): void {
  for (const s of rooms.get(id)?.values() ?? []) send(s.ws, { ...event, id });
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

export function handleScreenplayMessage(ws: WebSocket, user: WsUser, data: Record<string, unknown>): void {
  const id = Number(data.id);
  const clientId = str(data.clientId, 64);
  if (!Number.isInteger(id) || !clientId) return;
  if (data.type === 'sp:leave') {
    if (rooms.get(id)?.delete(clientId)) presence(id);
    return;
  }
  // sp:join and sp:where
  let room = rooms.get(id);
  let seat = room?.get(clientId);
  if (!seat) {
    const sp = getScreenplay(id);
    if (!sp || !hasTab(user.id, 'screenplays') || !accessTo(sp.id, sp.userId, user)) {
      send(ws, { type: 'sp:denied', id });
      return;
    }
    if (!room) rooms.set(id, (room = new Map()));
    seat = { ws, user, clientId, tab: 'script', field: null };
    room.set(clientId, seat);
  }
  seat.ws = ws;
  seat.tab = str(data.tab, 40) || seat.tab;
  seat.field = data.field === null ? null : str(data.field, 120) || seat.field;
  presence(id);
}

/** A socket closed: leave every room it was in. */
export function leaveAll(ws: WebSocket): void {
  for (const [id, room] of rooms) {
    let changed = false;
    for (const [k, s] of room) if (s.ws === ws) changed = room.delete(k) || changed;
    if (!room.size) rooms.delete(id);
    if (changed) presence(id);
  }
}
