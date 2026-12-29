import type { Room } from '@aahar/api-client';

/** "701 · Bed A", or "701" for a whole room: how a room or bed is named on screen and on its QR. */
export const roomLabel = (room: { bedId?: string | null; roomName: string }) =>
  room.bedId ? `${room.roomName} · Bed ${room.bedId}` : room.roomName;

/** Every restaurant a table's QR orders from, its main one first; none for a room or bed. */
export const tableRestaurants = (room: Pick<Room, 'moreRestaurants' | 'restaurant'>) =>
  room.restaurant ? [room.restaurant, ...(room.moreRestaurants ?? [])] : [];
