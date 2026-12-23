/** "701 · Bed A", or "701" for a whole room: how a room or bed is named on screen and on its QR. */
export const roomLabel = (room: { bedId?: string | null; roomName: string }) =>
  room.bedId ? `${room.roomName} · Bed ${room.bedId}` : room.roomName;
