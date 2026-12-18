import type { Server, Socket } from 'socket.io';
import type { CampaignRole, ServerToClientEvents } from '@vttrpg/shared';

export interface SocketData {
  userId: number;
  displayName: string;
  campaignId: number | null;
  role: CampaignRole | null;
}

// Eventos cliente → servidor são todos "(payload, ack)"; a validação é por Zod.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ClientEvents = Record<string, (payload: any, ack: (res: unknown) => void) => void>;

export type IoServer = Server<
  ClientEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;
export type IoSocket = Socket<
  ClientEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

export const rooms = {
  campaign: (id: number) => `c:${id}`,
  gm: (id: number) => `c:${id}:gm`,
  user: (id: number) => `u:${id}`,
};
